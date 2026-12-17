# App de Android

La consola de Umbral en el teléfono, hecha con Capacitor: el mismo código Angular de la web con un
proyecto nativo de Android alrededor. Añade lo que la web no puede dar: la sesión cifrada con el
hardware del teléfono, el bloqueo con huella y avisos con la app cerrada.

Requiere Android 8 o posterior. La administración (clientes, usuarios, sensores, auditoría) y el
acceso con Google o GitHub siguen solo en la web.

## Cómo funciona

```
App ──── HTTPS ────► API de Umbral ──── firma de IAM ────► función de Amplify ───► SNS
 ▲                                                                                  │
 └───────────────────────── Firebase Cloud Messaging ◄──────────────────────────────┘
```

La app habla solo con la API de Umbral, con las mismas reglas de permisos que la web. AWS Amplify y
Firebase se usan únicamente para los avisos. La app no contiene ningún secreto.

### Sesión

- El token de acceso vive en memoria. El de refresco se guarda cifrado con una clave del Android
  Keystore, que no se puede extraer del teléfono.
- Sin el bloqueo activado se cifra con AES-256-GCM.
- Con el bloqueo activado se cifra con RSA-OAEP. La clave pública cifra sin pedir nada, y así el
  token puede rotar mientras se usa la app. La privada exige una huella o una cara de clase fuerte en
  cada uso. No es una pantalla que se pueda saltar: sin la huella no hay token que leer.
- Si se pierde la cobertura a mitad de una rotación, la app repite la petición con la misma clave
  aleatoria de intento. La API acepta ese reintento durante 24 horas, solo si nadie ha usado el token
  que se perdió. Sin esa clave, un token repetido sigue contando como robo y cierra la sesión.
- Se vuelve a pedir al abrir la app y después de dos minutos en segundo plano. Si alguien registra
  otra huella en el teléfono, Android destruye la clave y hay que entrar con la contraseña. Si la
  sesión caduca, el bloqueo se reactiva solo al volver a entrar. Al cerrar sesión se desactiva.

### Avisos

| Cuándo | A quién |
|---|---|
| Se asigna una incidencia | Al analista |
| Una incidencia cambia de estado | A quien la reportó, salvo que el cambio sea suyo |
| Un sensor registra un evento crítico | A los administradores |

- El texto es genérico y solo lleva el identificador de la incidencia. El contenido se pide a la API
  al abrir la app, y la API vuelve a comprobar los permisos.
- Los eventos críticos se agrupan: como mucho un aviso cada diez minutos por empresa, con el número
  de eventos. Los del generador de demostración no avisan. Los que llegan dentro de esos diez minutos
  se suman al siguiente aviso, así que no salen hasta que llega otro evento crítico.
- Se envían después de responder a la petición. Si AWS falla, queda en el registro y Umbral sigue
  funcionando.
- El teléfono se da de baja al desactivar los avisos, al cerrar sesión, al cambiar la contraseña, al
  desactivar la cuenta y tras siete días sin abrir la app. Deja de recibir avisos al momento, y su
  identificador se borra de AWS en la siguiente alta, baja o envío. Sin red, la baja se repite al
  recuperarla.

## Seguridad

Revisión propia frente a las categorías de OWASP MASVS. No es una certificación.

| Categoría | Qué se hace | Qué queda fuera |
|---|---|---|
| Almacenamiento | Token cifrado con el Keystore, sin copias de seguridad de Android, sin datos de incidencias en disco, pantalla oculta en recientes desde Android 13 | En Android 8 a 12 la miniatura de recientes sí se ve. Se permiten las capturas de pantalla |
| Criptografía | AES-256-GCM y RSA-2048 con OAEP, claves generadas en el Keystore | |
| Autenticación | Permisos en la API, MFA, rotación del refresco con detección de reutilización, huella ligada a la clave | |
| Red | Solo HTTPS (`usesCleartextTraffic` desactivado), CSP que solo permite la API | No se fija el certificado: los de Let's Encrypt se renuevan con frecuencia y un fallo dejaría la app sin servicio |
| Plataforma | Solo se exporta la actividad principal, los datos de un aviso se validan antes de navegar, depuración del WebView desactivada en la versión publicada | |
| Código | `npm audit`, lint de Android y MobSF en cada cambio, R8 activado, dependencias vigiladas por Dependabot | |
| Resistencia | | No se detecta root ni manipulación. Los permisos no dependen de la app, así que alterarla no da acceso a nada más |
| Privacidad | Avisos desactivados por defecto, sin analítica, el identificador de Firebase se guarda como hash | Android muestra el título del aviso según los ajustes de la pantalla de bloqueo |

### Hallazgos de MobSF

La CI falla si MobSF encuentra un hallazgo alto que no esté en la lista de aceptados de
`scripts/mobsf.py`. Hay uno:

- **Cifrado CBC con relleno PKCS7.** Está en `CryptoObjectUtils`, de la biblioteca oficial
  `androidx.biometric`. Crea una clave de prueba para saber si el sensor es de clase fuerte y no cifra
  ningún dato. Se acepta solo en ese fichero.

## Puesta en marcha

### API

En Dokploy, `CORS_ORIGENES=https://localhost`. Es el origen desde el que carga la app; sin él no
puede entrar nadie. Con esto la app ya funciona, sin avisos.

### Avisos

1. **Firebase.** Crear un proyecto y una app de Android con el paquete
   `io.github.jesusdevcode.umbral`. Descargar `google-services.json` en `frontend/android/app/`. En
   Configuración del proyecto, Cuentas de servicio, generar una clave privada. Esa clave da permiso
   para enviar avisos: no puede estar en el repositorio ni en la app.
2. **AWS.** Crear la cuenta con MFA en el usuario raíz y un presupuesto con alerta. En la región
   `eu-west-1`, abrir Amazon SNS, Push notifications, Create platform application. Elegir Firebase
   Cloud Messaging con autenticación por token y subir la clave del paso anterior. Copiar el ARN.
3. **Amplify.** Con las credenciales de AWS configuradas en el equipo, desde `movil-backend/`:
   `npm ci` y `SNS_APLICACION_ARN=<ARN> npm run sandbox`. La primera vez pide preparar la región (CDK
   bootstrap). Los valores `AvisosFuncion` y `AvisosUsuario` quedan en las salidas de la pila `acceso`
   en CloudFormation.
4. **Clave de la API.** En IAM, abrir el usuario `AvisosUsuario` y crear una clave de acceso. Ese
   usuario solo puede invocar la función.
5. **Dokploy.** Añadir `AVISOS_FUNCION`, `AVISOS_REGION`, `AVISOS_CLAVE_ID` y `AVISOS_CLAVE_SECRETA`,
   y volver a desplegar.
6. Compilar la app con el `google-services.json` en su sitio y activar los avisos en Mi cuenta.

### Versión firmada

1. Crear la clave una sola vez y guardar una copia fuera del equipo. Si se pierde, no se puede
   actualizar la app instalada:
   `keytool -genkeypair -keystore umbral.jks -alias umbral -keyalg RSA -keysize 3072 -validity 10000`
2. En GitHub, crear el environment `app-android` con los secretos `ANDROID_FIRMA_B64` (el fichero en
   base64), `ANDROID_FIRMA_CLAVE` y `GOOGLE_SERVICES_JSON` (el contenido, opcional).
3. Publicar con una etiqueta: `git tag app-v1.0.0` y `git push origin app-v1.0.0`.

El APK de depuración y el firmado tienen firmas distintas: para pasar de uno a otro hay que
desinstalar la app.

## Pruebas

Las pruebas E2E ejecutan la compilación de la app en Chromium contra la API real, con la parte nativa
simulada. Lo que sigue solo se puede comprobar en un teléfono:

- Cifrado del token y bloqueo con huella, también al registrar otra huella.
- Llegada de los avisos con la app abierta, en segundo plano y cerrada, y qué se abre al tocarlos.
- Gesto atrás, teclado y márgenes de las barras del sistema.
- Aviso de falta de conexión al activar el modo avión.
