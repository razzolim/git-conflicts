import type { ConflictFileInfo } from '../../shared/types';

interface FileListProps {
  files: ConflictFileInfo[];
  activePath: string | null;
  accepted: Record<string, boolean>;
  hunkCountByPath: Record<string, number>;
  willDelete: Record<string, boolean>;
  errors: Record<string, string>;
  onSelect(path: string): void;
}

function kindLabel(kind: ConflictFileInfo['kind']): { text: string; tone: string } | null {
  switch (kind) {
    case 'both-added':
      return { text: 'both added', tone: 'blue' };
    case 'deleted-by-them':
      return { text: 'deleted by them', tone: 'red' };
    case 'deleted-by-us':
      return { text: 'deleted by us', tone: 'red' };
    case 'both-deleted':
      return { text: 'both deleted', tone: 'red' };
    case 'both-modified':
      return { text: 'both modified', tone: '' };
    default:
      return null;
  }
}

function splitPath(filePath: string): { dir: string; name: string } {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx < 0) return { dir: '', name: filePath };
  return { dir: filePath.slice(0, idx), name: filePath.slice(idx + 1) };
}

export function FileList({
  files,
  activePath,
  accepted,
  hunkCountByPath,
  willDelete,
  errors,
  onSelect,
}: FileListProps) {
  return (
    <div className="file-list" role="listbox" aria-label="Conflicted files">
      {files.map((file) => {
        const { dir, name } = splitPath(file.path);
        const isAccepted = accepted[file.path] === true;
        const error = errors[file.path];
        const hunks = hunkCountByPath[file.path] ?? 0;
        const kind = kindLabel(file.kind);
        const isActive = file.path === activePath;

        return (
          <button
            key={file.path}
            type="button"
            role="option"
            aria-selected={isActive}
            className={`file-item${isActive ? ' active' : ''}`}
            title={file.path}
            onClick={() => onSelect(file.path)}
          >
            <span
              className={`file-status ${error ? 'error' : isAccepted ? 'accepted' : 'open'}`}
              title={error ? `Error: ${error}` : isAccepted ? 'Accepted' : 'Unresolved'}
            >
              {error ? '!' : isAccepted ? '✓' : '●'}
            </span>
            <span className="file-labels">
              <span className="file-name">{name}</span>
              {dir && <span className="file-dir">{dir}</span>}
              <span className="file-meta">
                {kind && <span className={`tag ${kind.tone}`}>{kind.text}</span>}
                {file.binary && <span className="tag">binary</span>}
                {!file.binary && !isAccepted && hunks > 0 && (
                  <span className="tag warn">
                    {hunks} hunk{hunks === 1 ? '' : 's'}
                  </span>
                )}
                {willDelete[file.path] && <span className="tag red">will delete</span>}
                {isAccepted && <span className="tag green">accepted</span>}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
