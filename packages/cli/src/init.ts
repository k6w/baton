/** Project bootstrap lives in the daemon (the app's /init runs it too); this keeps the CLI's imports and tests in place. */
export {
  ask,
  chooseDefaults,
  configToml,
  type DetectedAgent,
  type DetectedRules,
  detectAgents,
  detectRules,
  detectToolchain,
  type InitOptions,
  initProject,
  isInitialized,
  rulesToml,
  type Toolchain,
} from "@batonsh/daemon"
