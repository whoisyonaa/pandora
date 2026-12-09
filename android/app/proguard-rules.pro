# Capacitor bridge: plugins and their methods are looked up by reflection.
-keep public class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * { *; }
-keepclassmembers class * { @com.getcapacitor.PluginMethod public <methods>; }
-keep class com.getcapacitor.** { *; }
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
# Strip debug logging from release builds.
-assumenosideeffects class android.util.Log { public static int v(...); public static int d(...); public static int i(...); }
