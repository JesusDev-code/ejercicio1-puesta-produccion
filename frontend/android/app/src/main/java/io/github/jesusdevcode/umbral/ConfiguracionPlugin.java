package io.github.jesusdevcode.umbral;

import android.annotation.SuppressLint;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Con qué se ha compilado esta app. */
@CapacitorPlugin(name = "Configuracion")
public class ConfiguracionPlugin extends Plugin {

    /**
     * Si la app lleva la configuración de Firebase (google-services.json). Sin ella, pedir el
     * identificador de avisos cerraría la app, así que se pregunta antes.
     */
    @PluginMethod
    @SuppressLint("DiscouragedApi") // El recurso solo existe si se compiló con google-services.json
    public void avisos(PluginCall call) {
        int id = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
        JSObject respuesta = new JSObject();
        respuesta.put("disponible", id != 0);
        call.resolve(respuesta);
    }
}
