/** Entry of the worker when Baton runs from source (a compiled Baton runs `dictation-worker` instead). Never import it. */
import { dictationWorker } from "./worker.ts"

await dictationWorker()
