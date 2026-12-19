/** Baton as an ACP agent: `baton acp` serves this on stdio (see docs/acp-server.md). */
export { acpKind, acpPermissionOptions, acpPlan, acpToolContent, acpToolId, hasAudio, promptText } from "./map.ts"
export { type BatonAcpOptions, BatonAcpServer, ndJsonStream, type OpenedProject, type Project } from "./server.ts"
