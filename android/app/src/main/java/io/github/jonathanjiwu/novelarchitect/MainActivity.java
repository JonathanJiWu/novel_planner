package io.github.jonathanjiwu.novelarchitect;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugins that live in this app (not in an npm package) are registered before the bridge starts.
        registerPlugin(NovelArchitectPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
