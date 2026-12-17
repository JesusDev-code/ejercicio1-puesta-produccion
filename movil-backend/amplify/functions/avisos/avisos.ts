import {
  CreatePlatformEndpointCommand,
  DeleteEndpointCommand,
  PublishCommand,
  SetEndpointAttributesCommand,
  type SNSClient,
} from '@aws-sdk/client-sns';

/**
 * Registra teléfonos en SNS, les envía avisos y los da de baja. A quién se avisa y de qué lo decide
 * la API de Umbral, que es donde viven los permisos.
 */
type Peticion =
  | { accion: 'registrar'; token: string }
  | { accion: 'enviar'; arns: string[]; titulo: string; texto: string; datos: Record<string, string> }
  | { accion: 'borrar'; arns: string[] };

/** Errores de SNS que significan que ese teléfono ya no tiene la app. */
const CADUCADO = new Set(['EndpointDisabledException', 'EndpointDisabled', 'NotFoundException', 'NotFound']);

const nombre = (error: unknown) => (error instanceof Error ? error.name : '');

export async function atender(sns: SNSClient, aplicacion: string, entrada: unknown): Promise<object> {
  const peticion = entrada as Peticion;
  switch (peticion?.accion) {
    case 'registrar':
      return { arn: await registrar(sns, aplicacion, peticion.token) };
    case 'enviar':
      return { caducados: await enviar(sns, peticion) };
    case 'borrar':
      await Promise.all(peticion.arns.map((arn) => sns.send(new DeleteEndpointCommand({ EndpointArn: arn }))));
      return {};
    default:
      throw new Error('Acción desconocida');
  }
}

async function registrar(sns: SNSClient, aplicacion: string, token: string): Promise<string> {
  // Con el mismo token devuelve el ARN que ya existía
  const { EndpointArn } = await sns.send(
    new CreatePlatformEndpointCommand({ PlatformApplicationArn: aplicacion, Token: token }),
  );
  if (!EndpointArn) throw new Error('SNS no ha devuelto un ARN');
  // SNS desactiva un teléfono al que no ha podido entregar; si se registra de nuevo, vuelve a valer
  await sns.send(
    new SetEndpointAttributesCommand({ EndpointArn, Attributes: { Enabled: 'true', Token: token } }),
  );
  return EndpointArn;
}

async function enviar(sns: SNSClient, p: Extract<Peticion, { accion: 'enviar' }>): Promise<string[]> {
  const mensaje = JSON.stringify({
    default: p.titulo,
    GCM: JSON.stringify({
      fcmV1Message: {
        message: {
          notification: { title: p.titulo, body: p.texto },
          data: p.datos,
          android: { priority: 'high', ttl: '86400s', notification: { channel_id: 'avisos' } },
        },
      },
    }),
  });
  const resultados = await Promise.allSettled(
    p.arns.map((arn) =>
      sns.send(new PublishCommand({ TargetArn: arn, MessageStructure: 'json', Message: mensaje })),
    ),
  );
  const caducados: string[] = [];
  let fallidos = 0;
  resultados.forEach((r, i) => {
    if (r.status === 'fulfilled') return;
    const arn = p.arns[i]!;
    if (CADUCADO.has(nombre(r.reason))) caducados.push(arn);
    // Un teléfono que falla no impide avisar a los demás
    else {
      fallidos++;
      console.error('No se ha podido avisar a un dispositivo:', nombre(r.reason));
    }
  });
  // Si no ha salido ninguno, quien llama tiene que saberlo para poder reintentarlo
  if (fallidos && fallidos === p.arns.length) throw new Error('No se ha podido enviar el aviso');
  return caducados;
}
