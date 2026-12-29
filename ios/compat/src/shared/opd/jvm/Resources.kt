package opd.jvm

import java.io.File
import java.io.InputStream
import kotlin.concurrent.Volatile

/** Where the files are that an APK carries as Java resources or assets. Set once when the app starts. */
@Volatile
var resourceFolder: File? = null

/** The packaged file [name], or null when there is none. */
fun resource(name: String): InputStream? = resourceFolder?.let { File(it, name) }?.takeIf { it.isFile }?.inputStream()

/** The scheme of the addresses that the app itself answers for. On iPhone it is one of its own; only tests keep Android's. */
@Volatile
var pageScheme: String = "https"
