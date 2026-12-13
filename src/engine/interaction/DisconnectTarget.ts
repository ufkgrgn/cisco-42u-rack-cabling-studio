import type { CableRun } from '../../core/types';

export function disconnectTarget(parent: HTMLElement, cable: CableRun) {
  const zone = document.createElement('div');
  zone.className = 'disconnect-target';
  zone.textContent = 'Drop to disconnect';
  zone.style.setProperty('--wire',cable.color);
  parent.appendChild(zone);
  const bounds = zone.getBoundingClientRect();
  return {
    cable,
    hit(e: PointerEvent) {
      const over = e.clientX >= bounds.left && e.clientX <= bounds.right &&
        e.clientY >= bounds.top && e.clientY <= bounds.bottom;
      zone.classList.toggle('armed',over);
      return over;
    },
    remove: () => zone.remove(),
  };
}
