package io.github.jesusdevcode.umbral;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricManager.Authenticators;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PublicKey;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;

/**
 * Guarda el token de refresco cifrado. Las claves se crean dentro del Keystore de Android y no se
 * pueden extraer: en disco solo queda el texto cifrado.
 *
 * - Sin huella: AES-256-GCM.
 * - Con huella: RSA-OAEP. Cifrar usa la clave pública y no pide nada, así que el token puede rotar
 *   mientras se usa la app. Descifrar usa la privada, y el Keystore solo la deja usar después de
 *   una huella válida: no es una pantalla que se pueda saltar, sin huella no hay token.
 *
 * Una vez descifrado, el token se queda en memoria hasta que la app pasa un rato en segundo plano.
 * Si el Keystore falla, la operación falla. Nunca se guarda el token sin cifrar.
 */
@CapacitorPlugin(name = "AlmacenSeguro")
public class AlmacenSeguroPlugin extends Plugin {

    private static final String PROVEEDOR = "AndroidKeyStore";
    private static final String ALIAS = "umbral.refresco";
    private static final String ALIAS_HUELLA = "umbral.refresco.huella";
    private static final String TRANSFORMACION = "AES/GCM/NoPadding";
    private static final String TRANSFORMACION_HUELLA = "RSA/ECB/OAEPWithSHA-256AndMGF1Padding";
    /** El Keystore usa SHA-1 en MGF1 aunque el resumen sea SHA-256: hay que decirlo al cifrar. */
    private static final OAEPParameterSpec OAEP =
        new OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT);
    private static final int BITS_ETIQUETA = 128;
    private static final String PREFERENCIAS = "umbral.sesion";
    private static final String CAMPO = "refresco";
    private static final String CAMPO_HUELLA = "refresco.huella";
    /** La persona quiere el bloqueo. Sobrevive a una sesión caducada: se reactiva al volver a entrar. */
    private static final String CAMPO_PREFERENCIA = "huella.activada";
    /** Fuera de la app más de esto, hay que volver a poner la huella. */
    private static final long ESPERA_BLOQUEO_MS = 2 * 60 * 1000;

    /** Código del error cuando la persona cancela o no puede poner la huella. El token sigue guardado. */
    private static final String BLOQUEADA = "BLOQUEADA";

    private interface AlAbrir {
        void abierto(String valor);
    }

    /** El token rota desde un hilo y la huella contesta en otro: leer, cifrar y escribir van juntos. */
    private final Object candado = new Object();
    private volatile String abierto;
    /** Ha pasado el tiempo en segundo plano: nada vuelve a abrir el token salvo la huella. */
    private volatile boolean bloqueado;
    private long ocultaDesde;

    @PluginMethod
    public void guardar(PluginCall call) {
        String valor = call.getString("valor");
        if (valor == null || valor.isEmpty()) {
            call.reject("Falta el valor");
            return;
        }
        synchronized (candado) {
            try {
                if (conHuella() || recuperarHuella()) {
                    escribir(CAMPO_HUELLA, cifrarConHuella(valor), CAMPO);
                    if (!bloqueado) abierto = valor;
                } else {
                    escribir(CAMPO, cifrar(valor), CAMPO_HUELLA);
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("No se ha podido cifrar", e);
            }
        }
    }

    /** Vuelve a crear la clave si el bloqueo estaba activado cuando caducó la sesión anterior. */
    private boolean recuperarHuella() {
        if (!preferencias().getBoolean(CAMPO_PREFERENCIA, false)) return false;
        try {
            crearClaveConHuella();
            return true;
        } catch (Exception e) {
            // Ya no hay ninguna huella registrada en el teléfono: no se puede mantener
            preferencias().edit().remove(CAMPO_PREFERENCIA).commit();
            return false;
        }
    }

    @PluginMethod
    public void leer(PluginCall call) {
        if (!conHuella()) {
            responder(call, descifrar());
            return;
        }
        String enMemoria = abierto;
        if (enMemoria != null && !bloqueado) {
            responder(call, enMemoria);
            return;
        }
        pedirHuella(call, null, "Desbloquear Umbral", (valor) -> {
            abierto = valor;
            bloqueado = false;
            responder(call, valor);
        });
    }

    /** Con `ajustes`, olvida también que el bloqueo estaba activado. */
    @PluginMethod
    public void borrar(PluginCall call) {
        boolean borrado;
        synchronized (candado) {
            borrado = olvidar();
            if (Boolean.TRUE.equals(call.getBoolean("ajustes"))) {
                borrado &= preferencias().edit().remove(CAMPO_PREFERENCIA).commit();
            }
        }
        if (borrado) call.resolve();
        else call.reject("No se ha podido borrar");
    }

    @PluginMethod
    public void estadoHuella(PluginCall call) {
        int resultado = BiometricManager.from(getContext()).canAuthenticate(Authenticators.BIOMETRIC_STRONG);
        JSObject respuesta = new JSObject();
        respuesta.put("disponible", resultado == BiometricManager.BIOMETRIC_SUCCESS);
        respuesta.put("activa", conHuella());
        call.resolve(respuesta);
    }

    /** Pide la huella antes de cambiar nada: si no funciona, la sesión se queda como estaba. */
    @PluginMethod
    public void activarHuella(PluginCall call) {
        String valor = conHuella() ? null : descifrar();
        if (valor == null) {
            call.reject("No hay una sesión que proteger");
            return;
        }
        try {
            crearClaveConHuella();
            String cifrado = cifrarConHuella(valor);
            pedirHuella(call, cifrado, "Activar el bloqueo", (leido) -> {
                // El token puede haber rotado mientras el diálogo estaba abierto: vale el último
                String actual = descifrar();
                if (actual == null) {
                    call.reject("No hay una sesión que proteger");
                    return;
                }
                try {
                    escribir(CAMPO_HUELLA, cifrarConHuella(actual), CAMPO);
                    preferencias().edit().putBoolean(CAMPO_PREFERENCIA, true).commit();
                    abierto = actual;
                    bloqueado = false;
                    call.resolve();
                } catch (Exception e) {
                    call.reject("No se ha podido activar", e);
                }
            });
        } catch (Exception e) {
            call.reject("No se ha podido activar", e);
        }
    }

    @PluginMethod
    public void desactivarHuella(PluginCall call) {
        if (!conHuella()) {
            call.resolve();
            return;
        }
        pedirHuella(call, null, "Quitar el bloqueo", (leido) -> {
            try {
                escribir(CAMPO, cifrar(leido), CAMPO_HUELLA);
                preferencias().edit().remove(CAMPO_PREFERENCIA).commit();
                abierto = null;
                bloqueado = false;
                borrarClave(ALIAS_HUELLA);
                call.resolve();
            } catch (Exception e) {
                call.reject("No se ha podido quitar", e);
            }
        });
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        ocultaDesde = SystemClock.elapsedRealtime();
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        if (!conHuella() || abierto == null || ocultaDesde == 0) return;
        if (SystemClock.elapsedRealtime() - ocultaDesde < ESPERA_BLOQUEO_MS) return;
        synchronized (candado) {
            abierto = null;
            bloqueado = true;
        }
        notifyListeners("bloqueada", new JSObject());
    }

    // --- Huella ---

    /** `cifrado` null: lo que haya guardado al poner la huella, que puede haber rotado entre tanto. */
    private void pedirHuella(PluginCall call, String cifrado, String titulo, AlAbrir alAbrir) {
        Cipher descifrador;
        try {
            Key privada = almacen().getKey(ALIAS_HUELLA, null);
            descifrador = Cipher.getInstance(TRANSFORMACION_HUELLA);
            descifrador.init(Cipher.DECRYPT_MODE, privada, OAEP);
        } catch (Exception e) {
            // Android destruye la clave si alguien añade otra huella o quita el bloqueo de pantalla:
            // el token ya no se puede recuperar y hay que volver a entrar con la contraseña
            perdida(call);
            return;
        }
        BiometricPrompt.PromptInfo texto = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(titulo)
            .setSubtitle("Usa la huella o la cara")
            .setNegativeButtonText("Cancelar")
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG)
            .build();

        getActivity().runOnUiThread(() -> {
            // Con la app ya en segundo plano Android descarta el diálogo sin avisar
            if (getActivity().getSupportFragmentManager().isStateSaved()) {
                call.reject("La app no está en pantalla", BLOQUEADA);
                return;
            }
            new BiometricPrompt(
                getActivity(),
                ContextCompat.getMainExecutor(getContext()),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationError(int codigo, @NonNull CharSequence mensaje) {
                        call.reject(mensaje.toString(), BLOQUEADA);
                    }

                    @Override
                    public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult resultado) {
                        synchronized (candado) {
                            String valor;
                            try {
                                Cipher autorizado = resultado.getCryptoObject().getCipher();
                                String registro = cifrado != null ? cifrado : preferencias().getString(CAMPO_HUELLA, "");
                                byte[] claro = autorizado.doFinal(Base64.decode(registro, Base64.NO_WRAP));
                                valor = new String(claro, StandardCharsets.UTF_8);
                            } catch (Exception e) {
                                perdida(call);
                                return;
                            }
                            alAbrir.abierto(valor);
                        }
                    }
                }
            ).authenticate(texto, new BiometricPrompt.CryptoObject(descifrador));
        });
    }

    private void perdida(PluginCall call) {
        // Al activar, el token sigue además en el almacén sin huella: ese no se toca
        if (conHuella()) {
            olvidar();
            if (call.getMethodName().equals("leer")) {
                responder(call, null);
                return;
            }
        }
        call.reject("No se ha podido usar la huella");
    }

    private void crearClaveConHuella() throws GeneralSecurityException, java.io.IOException {
        borrarClave(ALIAS_HUELLA);
        KeyGenParameterSpec.Builder opciones = new KeyGenParameterSpec.Builder(ALIAS_HUELLA, KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(2048)
            .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true);
        // Una huella por cada uso de la clave. Antes de Android 11 ya es así por defecto
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            opciones.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        }
        KeyPairGenerator generador = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, PROVEEDOR);
        generador.initialize(opciones.build());
        generador.generateKeyPair();
    }

    private String cifrarConHuella(String valor) throws GeneralSecurityException, java.io.IOException {
        // Copia de la clave pública fuera del Keystore: dentro, también pediría la huella
        byte[] publica = almacen().getCertificate(ALIAS_HUELLA).getPublicKey().getEncoded();
        PublicKey clave = KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(publica));
        Cipher cifrador = Cipher.getInstance(TRANSFORMACION_HUELLA);
        cifrador.init(Cipher.ENCRYPT_MODE, clave, OAEP);
        return base64(cifrador.doFinal(valor.getBytes(StandardCharsets.UTF_8)));
    }

    // --- Sin huella ---

    private String cifrar(String valor) throws GeneralSecurityException, java.io.IOException {
        Cipher cifrador = Cipher.getInstance(TRANSFORMACION);
        // Sin IV propio: el Keystore genera uno aleatorio en cada cifrado
        cifrador.init(Cipher.ENCRYPT_MODE, clave());
        byte[] cifrado = cifrador.doFinal(valor.getBytes(StandardCharsets.UTF_8));
        return base64(cifrador.getIV()) + "." + base64(cifrado);
    }

    private String descifrar() {
        String registro = preferencias().getString(CAMPO, null);
        if (registro == null) return null;
        try {
            String[] partes = registro.split("\\.", 2);
            Cipher cifrador = Cipher.getInstance(TRANSFORMACION);
            cifrador.init(
                Cipher.DECRYPT_MODE,
                clave(),
                new GCMParameterSpec(BITS_ETIQUETA, Base64.decode(partes[0], Base64.NO_WRAP))
            );
            byte[] claro = cifrador.doFinal(Base64.decode(partes[1], Base64.NO_WRAP));
            return new String(claro, StandardCharsets.UTF_8);
        } catch (Exception e) {
            // Manipulado o cifrado con otra clave: no se puede recuperar, hay que volver a entrar
            preferencias().edit().remove(CAMPO).commit();
            return null;
        }
    }

    private SecretKey clave() throws GeneralSecurityException, java.io.IOException {
        SecretKey existente = (SecretKey) almacen().getKey(ALIAS, null);
        return existente != null ? existente : crearClave();
    }

    private static SecretKey crearClave() throws GeneralSecurityException {
        KeyGenerator generador = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVEEDOR);
        generador.init(
            new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return generador.generateKey();
    }

    // --- Comunes ---

    private boolean conHuella() {
        return preferencias().contains(CAMPO_HUELLA);
    }

    private boolean olvidar() {
        abierto = null;
        bloqueado = false;
        boolean borrado = preferencias().edit().remove(CAMPO).remove(CAMPO_HUELLA).commit();
        try {
            borrarClave(ALIAS_HUELLA);
        } catch (Exception e) {
            // Sin el texto cifrado, la clave suelta no abre nada
        }
        return borrado;
    }

    /** Escribe un registro y quita el otro en la misma operación: siempre hay uno y solo uno. */
    private void escribir(String campo, String registro, String otro) throws GeneralSecurityException {
        // commit y no apply: hay que saber que está en disco antes de dar el token por guardado
        if (!preferencias().edit().putString(campo, registro).remove(otro).commit()) {
            throw new GeneralSecurityException("No se ha podido escribir");
        }
    }

    private static KeyStore almacen() throws GeneralSecurityException, java.io.IOException {
        KeyStore almacen = KeyStore.getInstance(PROVEEDOR);
        almacen.load(null);
        return almacen;
    }

    private static void borrarClave(String alias) throws GeneralSecurityException, java.io.IOException {
        KeyStore almacen = almacen();
        if (almacen.containsAlias(alias)) almacen.deleteEntry(alias);
    }

    private SharedPreferences preferencias() {
        return getContext().getSharedPreferences(PREFERENCIAS, Context.MODE_PRIVATE);
    }

    private static String base64(byte[] datos) {
        return Base64.encodeToString(datos, Base64.NO_WRAP);
    }

    private static void responder(PluginCall call, String valor) {
        JSObject respuesta = new JSObject();
        respuesta.put("valor", valor == null ? JSONObject.NULL : valor);
        call.resolve(respuesta);
    }
}
