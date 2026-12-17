# Avisos de la app móvil (AWS Amplify)

Una función de AWS Lambda, definida con Amplify Gen 2, que registra teléfonos en Amazon SNS, les
envía avisos y los da de baja. No guarda datos ni decide a quién se avisa: eso lo hace la API de
Umbral, que es la única que puede invocarla.

| Fichero | Contenido |
|---|---|
| `amplify/backend.ts` | Permisos de la función y usuario de IAM con el que entra la API |
| `amplify/functions/avisos/avisos.ts` | Lógica: registrar, enviar y borrar |
| `pruebas/avisos.test.ts` | Pruebas con un SNS simulado |

```bash
npm ci
npm run comprobar && npm test
SNS_APLICACION_ARN=arn:aws:sns:... npm run sandbox   # despliega en la cuenta de AWS configurada
npm run borrar                                       # borra lo desplegado
```

La función no tiene dirección pública y solo puede usar la aplicación de SNS indicada. La puesta en
marcha completa está en [`docs/app-movil.md`](../docs/app-movil.md).

`npm audit` avisa de vulnerabilidades en las herramientas de despliegue de Amplify, que se ejecutan
en el equipo de quien despliega. En lo que se sube a AWS (`npm audit --omit=dev`) no hay ninguna, y
es lo que comprueba la CI.
