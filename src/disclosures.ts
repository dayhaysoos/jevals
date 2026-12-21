/** Owns disclosure lifetimes, safe deferred rendering, and focus restoration.
 * DOM adapters choose markup/placement; native close and toggle events own dismissal. */
export class Disclosures {
  private active = new Map<
    HTMLElement,
    { triggerId: string; unsaved?: () => boolean }
  >();
  private resumeNavigation?: () => void;
  private bound = new WeakSet<HTMLElement>();
  private deferred = false;
  constructor(private render: () => void) {
    document.addEventListener("focusout", () => {
      setTimeout(() => this.flush(), 0);
    });
  }
  /** The latest data is already in memory. A field can delay display
   * until blur without asking the workbench to fetch it again. */
  backgroundUpdate() {
    if (this.blocked()) return;
    const active = document.activeElement;
    const control = active?.matches(
      ".results select[id], .results [data-results-view], .history-pagination button[id]",
    )
      ? active.id
      : undefined;
    if (!control && active?.matches("input,textarea,select")) {
      this.defer();
      return;
    }
    this.clear();
    this.render();
    // Keep a focused picker or grid control through evidence and column reads.
    if (control)
      document.getElementById(control)?.focus({ preventScroll: true });
  }
  defer(): void {
    this.deferred = true;
  }
  clear(): void {
    this.deferred = false;
  }
  blocked(): boolean {
    if (!this.active.size) return false;
    this.defer();
    return true;
  }
  /** Native Back and Forward already moved the address. Wait for the
   * last dismissal and read only the most recent destination. */
  deferNavigation(resume: () => void) {
    if (!this.active.size) return false;
    this.resumeNavigation = resume;
    return true;
  }

  cancelNavigation() {
    this.resumeNavigation = undefined;
  }

  hasUnsavedInput() {
    for (const [surface, { unsaved }] of this.active)
      if (this.shown(surface) && unsaved?.()) return true;
    return false;
  }

  open(
    surface: HTMLElement,
    trigger: HTMLElement,
    unsaved?: () => boolean,
  ): void {
    if (this.active.has(surface) && this.shown(surface)) return;
    if (!this.bound.has(surface)) {
      this.bound.add(surface);
      const closed = () => {
        const id = this.active.get(surface)?.triggerId;
        // Native events are queued; an earlier close must not dismiss a reopened surface.
        if (id === undefined || this.shown(surface)) return;
        this.active.delete(surface);
        const restore =
          surface instanceof HTMLDialogElement ||
          surface.contains(document.activeElement) ||
          document.activeElement === document.body ||
          document.activeElement?.id === id;
        this.flush(restore);
        if (!this.active.size) {
          if (restore) document.getElementById(id)?.focus();
          const resume = this.resumeNavigation;
          this.resumeNavigation = undefined;
          resume?.();
        }
      };
      if (surface instanceof HTMLDialogElement) {
        surface.addEventListener("keydown", (event) => {
          if (event.key !== "Tab") return;
          const controls = [
            ...surface.querySelectorAll<HTMLElement>(
              "a[href], button, input, textarea, select, summary, [tabindex]",
            ),
          ].filter(
            (el) =>
              el.tabIndex >= 0 &&
              !el.matches(":disabled") &&
              el.getClientRects().length > 0 &&
              getComputedStyle(el).visibility !== "hidden",
          );
          if (!controls.length) {
            event.preventDefault();
            surface.focus();
            return;
          }
          const first = controls[0],
            last = controls[controls.length - 1];
          if (
            !surface.contains(document.activeElement) ||
            (event.shiftKey && document.activeElement === first) ||
            (!event.shiftKey && document.activeElement === last)
          ) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          }
        });
        // A gesture that starts in a field must not dismiss the form when released outside.
        let startedOnBackdrop = false;
        const outside = (event: MouseEvent) => {
          const bounds = surface.getBoundingClientRect();
          return (
            event.clientX < bounds.left ||
            event.clientX > bounds.right ||
            event.clientY < bounds.top ||
            event.clientY > bounds.bottom
          );
        };
        surface.addEventListener("pointerdown", (event) => {
          startedOnBackdrop =
            event.isPrimary &&
            event.button === 0 &&
            event.target === surface &&
            outside(event);
        });
        surface.addEventListener("pointercancel", () => {
          startedOnBackdrop = false;
        });
        surface.addEventListener("click", (event) => {
          const dismiss =
            startedOnBackdrop && event.target === surface && outside(event);
          startedOnBackdrop = false;
          if (dismiss) surface.close();
        });
        surface.addEventListener("close", () => {
          startedOnBackdrop = false;
        });
        surface.addEventListener("close", closed);
      } else
        surface.addEventListener("toggle", (event) => {
          if ((event as ToggleEvent).newState === "closed") closed();
        });
    }
    this.active.set(surface, { triggerId: trigger.id, unsaved });
    try {
      if (surface instanceof HTMLDialogElement) surface.showModal();
      else surface.showPopover();
    } catch (error) {
      this.active.delete(surface);
      throw error;
    }
  }
  private shown(surface: HTMLElement): boolean {
    return surface instanceof HTMLDialogElement
      ? surface.open
      : surface.matches(":popover-open");
  }
  private flush(restoreFocus = false): void {
    if (
      !this.deferred ||
      this.active.size ||
      (!restoreFocus &&
        document.activeElement?.matches("input,textarea,select"))
    )
      return;
    this.clear();
    this.render();
  }
}
