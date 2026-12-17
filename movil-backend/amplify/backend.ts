import { defineBackend } from '@aws-amplify/backend';
import { CfnOutput } from 'aws-cdk-lib';
import { PolicyStatement, User } from 'aws-cdk-lib/aws-iam';

import { avisos } from './functions/avisos/resource.ts';

const aplicacion = process.env['SNS_APLICACION_ARN'] ?? '';
if (!/^arn:aws:sns:[a-z0-9-]+:\d{12}:app\/GCM\/[\w.-]+$/.test(aplicacion)) {
  throw new Error('Falta SNS_APLICACION_ARN: el ARN de la aplicación de plataforma de SNS (ver README)');
}

const backend = defineBackend({ avisos });
const funcion = backend.avisos.resources.lambda;

// La función solo puede tocar la aplicación de Umbral y sus dispositivos
funcion.addToRolePolicy(
  new PolicyStatement({ actions: ['sns:CreatePlatformEndpoint'], resources: [aplicacion] }),
);
funcion.addToRolePolicy(
  new PolicyStatement({
    actions: ['sns:Publish', 'sns:SetEndpointAttributes', 'sns:DeleteEndpoint'],
    resources: [`${aplicacion.replace(':app/', ':endpoint/')}/*`],
  }),
);

// La API de Umbral entra con este usuario, que solo puede invocar esta función. La clave de acceso
// se crea a mano en la consola: si la creara CDK, quedaría escrita en la plantilla de CloudFormation
const pila = backend.createStack('acceso');
const api = new User(pila, 'ApiUmbral');
api.addToPolicy(new PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [funcion.functionArn] }));

new CfnOutput(pila, 'AvisosFuncion', { value: funcion.functionName });
new CfnOutput(pila, 'AvisosUsuario', { value: api.userName });
