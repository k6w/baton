/** The doctor checks live in the daemon (the app's /doctor runs them too); this keeps the CLI's imports and tests in place. */
export { type DoctorCheck as Check, gitRootOf, memoryCheck, strayHomeBaton } from "@batonsh/daemon"
