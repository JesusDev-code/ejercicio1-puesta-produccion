import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SNSClient } from '@aws-sdk/client-sns';

import { atender } from '../amplify/functions/avisos/avisos.ts';

const APP = 'arn:aws:sns:eu-west-1:123456789012:app/GCM/umbral';

type Orden = { tipo: string; entrada: Record<string, unknown> };

function snsFalso(responder: (o: Orden) => unknown = () => ({})) {
  const ordenes: Orden[] = [];
  const cliente = {
    send: async (c: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const orden = { tipo: c.constructor.name, entrada: c.input };
      ordenes.push(orden);
      return responder(orden);
    },
  };
  return { sns: cliente as unknown as SNSClient, ordenes };
}

const error = (name: string) => Object.assign(new Error(name), { name });

test('registrar devuelve el ARN y reactiva el dispositivo', async () => {
  const { sns, ordenes } = snsFalso((o) => (o.tipo === 'CreatePlatformEndpointCommand' ? { EndpointArn: 'arn:1' } : {}));
  assert.deepEqual(await atender(sns, APP, { accion: 'registrar', token: 't' }), { arn: 'arn:1' });
  assert.equal(ordenes[0]?.entrada['PlatformApplicationArn'], APP);
  assert.deepEqual(ordenes[1]?.entrada['Attributes'], { Enabled: 'true', Token: 't' });
});

test('enviar usa el formato de FCM v1 y separa los dispositivos caducados', async () => {
  const { sns, ordenes } = snsFalso((o) => {
    if (o.entrada['TargetArn'] === 'arn:viejo') throw error('EndpointDisabledException');
    if (o.entrada['TargetArn'] === 'arn:fallo') throw error('InternalErrorException');
    return {};
  });
  const r = await atender(sns, APP, {
    accion: 'enviar',
    arns: ['arn:viejo', 'arn:fallo', 'arn:bueno'],
    titulo: 'Título',
    texto: 'Texto',
    datos: { tipo: 'incidencia', id: '7' },
  });
  assert.deepEqual(r, { caducados: ['arn:viejo'] });
  assert.equal(ordenes.length, 3);
  const { message } = JSON.parse(JSON.parse(ordenes[2]?.entrada['Message'] as string).GCM).fcmV1Message;
  assert.deepEqual(message.notification, { title: 'Título', body: 'Texto' });
  assert.deepEqual(message.data, { tipo: 'incidencia', id: '7' });
  assert.equal(message.android.notification.channel_id, 'avisos');
});

test('si fallan todos los envíos, la función falla', async () => {
  const { sns } = snsFalso(() => {
    throw error('InternalErrorException');
  });
  await assert.rejects(atender(sns, APP, { accion: 'enviar', arns: ['arn:1'], titulo: 't', texto: 'x', datos: {} }));
});

test('borrar y acción desconocida', async () => {
  const { sns, ordenes } = snsFalso();
  await atender(sns, APP, { accion: 'borrar', arns: ['arn:1', 'arn:2'] });
  assert.equal(ordenes.length, 2);
  await assert.rejects(atender(sns, APP, { accion: 'otra' }), /desconocida/);
  await assert.rejects(atender(sns, APP, null), /desconocida/);
});
