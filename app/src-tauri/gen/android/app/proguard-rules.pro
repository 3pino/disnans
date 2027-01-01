# Keeps class and method names readable in the stack traces of diagnostic reports. R8 still rewrites
# line numbers: the source lines need `retrace` and the build's mapping.txt.
-keepattributes SourceFile,LineNumberTable
-dontobfuscate
