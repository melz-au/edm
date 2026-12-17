import { memo } from 'react';

/**
 * A group's container: a labelled box drawn behind its tables. Its size comes
 * from where the tables are; dragging the header moves them all (see App).
 * Only the header takes the pointer, so lines and tables inside stay usable.
 */
function GroupNode({ data }) {
  const { group, count, onEdit, onTidy } = data;
  return (
    <div className={`erd-group color-${group.color}`} style={{ width: data.width, height: data.height }}>
      <div
        className="erd-group__header"
        title="Drag to move the group; click to rename, recolour, tidy or ungroup"
        onClick={(e) => {
          e.stopPropagation();
          onEdit?.(e);
        }}
      >
        <span className="erd-group__name">{group.name}</span>
        <span className="erd-group__count">{count}</span>
        {onTidy && count > 1 && (
          <button
            type="button"
            className="erd-group__tidy nodrag"
            title="Tidy this group: its tables close together, with the fewest crossing lines, in the least space"
            aria-label={`Tidy ${group.name}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onTidy();
            }}
          >
            ✦ Tidy
          </button>
        )}
      </div>
    </div>
  );
}

export default memo(GroupNode);
