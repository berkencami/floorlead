// The task board: the plan's tasks in four columns, moving as workers take them, finish them or
// get stuck. It follows the run's plan, or the plan waiting on its card.
import type { BoardTask, TaskBoard, TaskStatus } from '../../shared/api.ts';

const COLUMNS: Array<[TaskStatus, string]> = [
  ['todo', 'To do'],
  ['doing', 'Doing'],
  ['done', 'Done'],
  ['stuck', 'Stuck'],
];

function Card({ t }: { t: BoardTask }) {
  return (
    <li className={`task-card ${t.status}`}>
      <div className="task-card-head">
        <span className="task-id">{t.id}</span>
        <span className="muted">{t.worker ?? t.role}</span>
      </div>
      <div className="task-title">{t.title || 'Untitled task'}</div>
      {t.brief?.length ? <div className="task-brief muted">brief: {t.brief.join(', ')}</div> : null}
    </li>
  );
}

export function TasksPanel({ board }: { board: TaskBoard | null }) {
  if (!board) {
    return (
      <p className="empty-note">
        No plan yet. When the manager proposes a plan, its tasks show up here and move as the team works.
      </p>
    );
  }
  const done = board.tasks.filter((t) => t.status === 'done').length;
  return (
    <section className="board">
      <p className="board-goal">
        <strong>{board.goal}</strong>
        <span className="muted">
          {' '}
          · {done}/{board.tasks.length} done
        </span>
      </p>
      <div className="board-columns">
        {COLUMNS.map(([status, label]) => {
          const tasks = board.tasks.filter((t) => t.status === status);
          return (
            <div key={status} className={`board-column ${status}`}>
              <h3>
                {label} <span className="muted">{tasks.length}</span>
              </h3>
              <ul>
                {tasks.map((t) => (
                  <Card key={t.id} t={t} />
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
