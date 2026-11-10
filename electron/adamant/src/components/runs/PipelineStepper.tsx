import { type Stage } from '../../lib/stages'

// Placeholder owned by Yuvansh (status and timeline components). Lists the
// stages as text; his commit replaces it with the visual stepper. The stage
// data comes from lib/stages.ts (Shreya) and must not change shape here.

export function PipelineStepper({ stages }: { stages: Stage[] }) {
  return (
    <ol className="pipeline" aria-label="Run progress">
      {stages.map((stage) => (
        <li key={stage.key} className={`pipeline-step is-${stage.state}`}>
          {stage.title}: {stage.detail || stage.state}
        </li>
      ))}
    </ol>
  )
}
