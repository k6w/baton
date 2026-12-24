/**
 * What local dictation downloads, pinned: the speech engine (sherpa-onnx, Apache-2.0) per platform and the
 * models it can run. Every file has a fixed version, size and SHA-256; nothing here is fetched before the
 * user says yes (see install.ts). To update: change the version / revision and every hash together.
 */

export interface PinnedFile {
  /** File name in Baton's folder. */
  name: string
  url: string
  bytes: number
  sha256: string
}

export interface EngineBuild extends PinnedFile {
  /** Members of the .tgz that are kept: the onnxruntime library, then the engine's C API. */
  libs: [runtime: string, api: string]
}

export const ENGINE_VERSION = "2.0.4"
const ENGINE = { name: "sherpa-onnx", version: ENGINE_VERSION, license: "Apache-2.0", home: "https://github.com/k2-fsa/sherpa-onnx" }

export { ENGINE as ENGINE_INFO }

const engine = (platform: string, bytes: number, sha256: string, libs: [string, string]): EngineBuild => ({
  name: `sherpa-onnx-${platform}-${ENGINE_VERSION}.tgz`,
  // the project's own prebuilt libraries, published on npm (nothing is installed through npm)
  url: `https://registry.npmjs.org/sherpa-onnx-${platform}/-/sherpa-onnx-${platform}-${ENGINE_VERSION}.tgz`,
  bytes,
  sha256,
  libs,
})
const DLL: [string, string] = ["onnxruntime.dll", "sherpa-onnx-c-api.dll"]
const SO: [string, string] = ["libonnxruntime.so", "libsherpa-onnx-c-api.so"]
const DYLIB: [string, string] = ["libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib"]

/** By `${process.platform}-${process.arch}`. */
export const ENGINES: Record<string, EngineBuild> = {
  "win32-x64": engine("win-x64", 9321134, "c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee", DLL),
  "win32-arm64": engine("win-arm64", 8901508, "726746f2ffb97df9586a8be2ef2f188d387ab33476486e5585fb612e6077bd19", DLL),
  "linux-x64": engine("linux-x64", 11957555, "12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab", SO),
  "linux-arm64": engine("linux-arm64", 14753238, "ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19", SO),
  "darwin-x64": engine("darwin-x64", 12045255, "59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f", DYLIB),
  "darwin-arm64": engine("darwin-arm64", 10822267, "a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0", DYLIB),
}

export type ModelId = "parakeet" | "whisper-small" | "whisper-base"

export interface SpeechModel {
  id: ModelId
  title: string
  /** For the setup screen: what it's good for. */
  blurb: string
  license: string
  source: string
  kind: "transducer" | "whisper"
  /** Obeys a language hint (`dictation.language`); the others detect it themselves. */
  takesLanguage: boolean
  /** In this order: encoder, decoder, (joiner,) tokens. */
  files: PinnedFile[]
}

const hf =
  (repo: string, revision: string) =>
  (name: string, bytes: number, sha256: string): PinnedFile => ({
    name,
    url: `https://huggingface.co/${repo}/resolve/${revision}/${name}`,
    bytes,
    sha256,
  })
const parakeet = hf("csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "47ae16ffe8296c615b38407145d645adf5f9e8c0")
const small = hf("csukuangfj/sherpa-onnx-whisper-small", "8f3c18b358db4d1f2fc1eae49d75cd20989e4309")
const base = hf("csukuangfj/sherpa-onnx-whisper-base", "bb53ee204431c90d314c1cc08d28d23e5b7927cc")
const WHISPER_TOKENS = "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126"

export const MODELS: Record<ModelId, SpeechModel> = {
  parakeet: {
    id: "parakeet",
    title: "Parakeet v3",
    blurb: "fastest and most accurate · 25 European languages",
    license: "CC-BY-4.0 (NVIDIA)",
    source: "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3",
    kind: "transducer",
    takesLanguage: false,
    files: [
      parakeet("encoder.int8.onnx", 653312901, "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8"),
      parakeet("decoder.int8.onnx", 11845274, "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"),
      parakeet("joiner.int8.onnx", 6355277, "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"),
      parakeet("tokens.txt", 93939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
    ],
  },
  "whisper-small": {
    id: "whisper-small",
    title: "Whisper small",
    blurb: "about 100 languages · several times slower",
    license: "MIT (OpenAI)",
    source: "https://github.com/openai/whisper",
    kind: "whisper",
    takesLanguage: true,
    files: [
      small("small-encoder.int8.onnx", 112442483, "4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9"),
      small("small-decoder.int8.onnx", 262226114, "acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee"),
      small("small-tokens.txt", 816730, WHISPER_TOKENS),
    ],
  },
  "whisper-base": {
    id: "whisper-base",
    title: "Whisper base",
    blurb: "about 100 languages · smallest download, least accurate",
    license: "MIT (OpenAI)",
    source: "https://github.com/openai/whisper",
    kind: "whisper",
    takesLanguage: true,
    files: [
      base("base-encoder.int8.onnx", 29120534, "0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11"),
      base("base-decoder.int8.onnx", 130672026, "9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d"),
      base("base-tokens.txt", 816730, WHISPER_TOKENS),
    ],
  },
}
