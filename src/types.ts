export type OutcomeKind = 'PASS' | 'RED' | 'LOAD_ERROR' | 'SKIP' | 'INFRA_ERROR';
export interface Outcome { kind: OutcomeKind; message?: string }
export interface CaseResult { file: string; name: string; outcome: Outcome }
export interface FileError { file: string; message: string }
export interface RunnerReport { cases: CaseResult[]; fileErrors: FileError[] }
export interface ChangedFile { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed' }
export type RunnerId = 'vitest' | 'jest' | 'mocha' | 'pytest' | 'node-test';
export type TestStatus = 'PROVEN' | 'DEPENDS_ON_CHANGE' | 'VACUOUS' | 'BROKEN' | 'UNVERIFIED' | 'ADDED' | 'ERROR';
export type Verdict = 'PROVEN' | 'PARTIAL' | 'DEPENDS_ON_CHANGE' | 'VACUOUS' | 'BROKEN' | 'UNVERIFIED' | 'ADDED' | 'NO_TESTS' | 'ERROR';
export interface CaseVerdict { file: string; name: string; base: OutcomeKind | 'MISSING'; head: OutcomeKind | 'MISSING'; status: TestStatus }
export interface VerdictResult { schemaVersion?: 1; verdict: Verdict; exitCode: 0 | 1 | 2; reason: string; baseSha: string; headSha: string; changedCaseCount?: number; cases: CaseVerdict[]; version?: string }
