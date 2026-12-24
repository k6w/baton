/** Entry of the Mac recorder when Baton runs from source (a compiled Baton runs `dictation-record` instead). Never import it. */
import { recordOnMac } from "./mac.ts"

await recordOnMac(process.argv.slice(2))
