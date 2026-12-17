import { SNSClient } from '@aws-sdk/client-sns';

import { atender } from './avisos.ts';

const sns = new SNSClient({});

export const handler = (peticion: unknown) => atender(sns, process.env['SNS_APLICACION_ARN'] ?? '', peticion);
