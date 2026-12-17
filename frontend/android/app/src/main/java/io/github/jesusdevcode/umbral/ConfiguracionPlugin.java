package io.github.jesusdevcode.umbral;

import android.annotation.SuppressLint;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;

/** Firebase en esta app: si está configurado y cómo dejar de recibir avisos. */
@CapacitorPlugin(name = "Configuracion")
public class ConfiguracionPlugin extends Plugin {

    /**
     * Si la app lleva la configuración de Firebase (google-services.json). Sin ella, pedir el
     * identificador de avisos cerraría la app, así que se pregunta antes.
     */
    @PluginMethod
    public void avisos(PluginCall call) {
        JSObject respuesta = new JSObject();
        respuesta.put("disponible", disponible());
        call.resolve(respuesta);
    }

    /** Como `unregister` del complemento de Capacitor, pero dice si Firebase lo ha hecho de verdad. */
    @PluginMethod
    public void olvidarAvisos(PluginCall call) {
        if (!disponible()) {
            call.resolve();
            return;
        }
        FirebaseMessaging.getInstance().setAutoInitEnabled(false);
        FirebaseMessaging.getInstance()
            .deleteToken()
            .addOnCompleteListener((tarea) -> {
                if (tarea.isSuccessful()) call.resolve();
                else call.reject("Firebase no ha olvidado el teléfono");
            });
    }

    @SuppressLint("DiscouragedApi") // El recurso solo existe si se compiló con google-services.json
    private boolean disponible() {
        return getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName()) != 0;
    }
}
