export interface BenchTask {
  id: string
  suite: string
  prompt: string
  expectedAnswer?: string
  metadata: Record<string, unknown>
}

export interface BenchResult {
  taskId: string
  suite: string
  response: string
  passed: boolean
  score: number
  latencyMs: number
  error?: string
  reason?: string
}

export interface SuiteRun {
  suite: string
  description: string
  results: BenchResult[]
  passRate: number
  avgLatencyMs: number
  totalTasks: number
  skipped: boolean
  skipReason?: string
}

export interface BenchRun {
  agent: string
  model?: string
  timestamp: string
  suites: SuiteRun[]
  overallPassRate: number
  avgLatencyMs: number
}

export interface BenchmarkSuite {
  name: string
  description: string
  metric: string
  requires: string[]
  loadTasks(dataDir: string, limit?: number): Promise<BenchTask[]>
  evaluate(task: BenchTask, response: string): Promise<{ passed: boolean; score: number; reason?: string }>
  buildPrompt(task: BenchTask): string
}

export interface AgentAdapter {
  name: string
  query(prompt: string, timeoutMs?: number, options?: { answerOnly?: boolean; suite?: string }): Promise<string>
  queryMultiTurn?(turns: Array<{ role: "user" | "assistant"; content: string }>, timeoutMs?: number): Promise<string>
}
