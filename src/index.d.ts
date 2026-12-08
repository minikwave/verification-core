export type Execution = {status: string; output?: unknown};
export type Verdict = boolean | null | undefined;
export type Check = {id: string; required?: boolean; validate(context: {output: unknown; evidence?: Record<string, unknown>}): Verdict};
export type Profile = {id: string; version: string; checks: Check[]};
export type VerificationResult = {status: "PASS" | "BLOCK" | "REVIEW"; mayContinue: boolean; profileId: string | null; profileVersion: string | null; checks: {id: string; required: boolean; status: "PASS" | "FAIL" | "UNKNOWN"; reason: string}[]};
export declare function verifyOutcome(input?: {execution?: Execution; profile?: Profile; evidence?: Record<string, unknown>}): VerificationResult;
export declare function evidenceCheck(id: string, key: string, validate: (value: unknown)=>Verdict): Check;
export declare function exactAmountCheck(id: string, key: string, expected: {amountMinor: string; currency: string}): Check;
