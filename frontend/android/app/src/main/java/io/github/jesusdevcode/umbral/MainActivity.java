package io.github.jesusdevcode.umbral;

import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AlmacenSeguroPlugin.class);
        registerPlugin(ConfiguracionPlugin.class);
        super.onCreate(savedInstanceState);
        // Las incidencias no se ven en la lista de aplicaciones recientes
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(false);
    }
}
