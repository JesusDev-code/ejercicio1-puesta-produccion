import { defineFunction } from '@aws-amplify/backend';

export const avisos = defineFunction({
  name: 'avisos',
  entry: './handler.ts',
  runtime: 24,
  memoryMB: 256,
  timeoutSeconds: 15,
  // La que se crea a mano en SNS con la cuenta de servicio de Firebase (ver README)
  environment: { SNS_APLICACION_ARN: process.env['SNS_APLICACION_ARN'] ?? '' },
});
