package io.github.jesusdevcode.umbral;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Guarda el token de refresco cifrado con AES-256-GCM. La clave se crea dentro del Keystore de
 * Android y no se puede extraer: en disco solo queda el texto cifrado.
 *
 * Si el Keystore falla, la operación falla. Nunca se guarda el token sin cifrar.
 */
@CapacitorPlugin(name = "AlmacenSeguro")
public class AlmacenSeguroPlugin extends Plugin {

    private static final String PROVEEDOR = "AndroidKeyStore";
    private static final String ALIAS = "umbral.refresco";
    private static final String TRANSFORMACION = "AES/GCM/NoPadding";
    private static final int BITS_ETIQUETA = 128;
    private static final String PREFERENCIAS = "umbral.sesion";
    private static final String CAMPO = "refresco";

    @PluginMethod
    public void guardar(PluginCall call) {
        String valor = call.getString("valor");
        if (valor == null || valor.isEmpty()) {
            call.reject("Falta el valor");
            return;
        }
        try {
            Cipher cifrador = Cipher.getInstance(TRANSFORMACION);
            // Sin IV propio: el Keystore genera uno aleatorio en cada cifrado
            cifrador.init(Cipher.ENCRYPT_MODE, clave());
            byte[] cifrado = cifrador.doFinal(valor.getBytes(StandardCharsets.UTF_8));
            String registro = base64(cifrador.getIV()) + "." + base64(cifrado);
            // commit y no apply: hay que saber que está en disco antes de dar el token por guardado
            if (!preferencias().edit().putString(CAMPO, registro).commit()) {
                call.reject("No se ha podido escribir");
                return;
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("No se ha podido cifrar", e);
        }
    }

    @PluginMethod
    public void leer(PluginCall call) {
        String registro = preferencias().getString(CAMPO, null);
        if (registro == null) {
            responder(call, null);
            return;
        }
        try {
            String[] partes = registro.split("\\.", 2);
            Cipher cifrador = Cipher.getInstance(TRANSFORMACION);
            cifrador.init(
                Cipher.DECRYPT_MODE,
                clave(),
                new GCMParameterSpec(BITS_ETIQUETA, Base64.decode(partes[0], Base64.NO_WRAP))
            );
            byte[] claro = cifrador.doFinal(Base64.decode(partes[1], Base64.NO_WRAP));
            responder(call, new String(claro, StandardCharsets.UTF_8));
        } catch (Exception e) {
            // Manipulado o cifrado con otra clave: no se puede recuperar, hay que volver a entrar
            preferencias().edit().remove(CAMPO).commit();
            responder(call, null);
        }
    }

    @PluginMethod
    public void borrar(PluginCall call) {
        if (preferencias().edit().remove(CAMPO).commit()) call.resolve();
        else call.reject("No se ha podido borrar");
    }

    private SecretKey clave() throws Exception {
        KeyStore almacen = KeyStore.getInstance(PROVEEDOR);
        almacen.load(null);
        SecretKey existente = (SecretKey) almacen.getKey(ALIAS, null);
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
