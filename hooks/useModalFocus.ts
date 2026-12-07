import { RefObject, useLayoutEffect, useRef } from 'react';

type ModalEntry = { element: HTMLElement; initialFocus: () => void; opener: HTMLElement | null };
const stack: ModalEntry[] = [];
const managedInert = new Map<HTMLElement, boolean>();
let originalOpener: HTMLElement | null = null;
const currentModal = () => stack.at(-1);
const ignoredHosts = () => Array.from(document.querySelectorAll<HTMLElement>('[data-modal-ignore]'));
const isIgnored = (node: Node) => ignoredHosts().some(host => host.contains(node));
const candidates = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')).filter(element => !element.hidden && !element.closest('[inert]') && element.getClientRects().length > 0);

// Rebuild from original values whenever the stack changes. A lower modal may
// close before the top one; it must neither enable that background nor leave it
// inert permanently. Only the current top owns focus and background isolation.
function refreshInert() {
  for (const [element, inert] of managedInert) element.inert = inert;
  managedInert.clear();
  let branch = currentModal()?.element;
  while (branch?.parentElement) {
    for (const sibling of Array.from(branch.parentElement.children)) {
      if (sibling !== branch && sibling instanceof HTMLElement && !sibling.matches('[data-modal-ignore]')) {
        managedInert.set(sibling, sibling.inert); sibling.inert = true;
      }
    }
    if (branch.parentElement === document.body) break;
    branch = branch.parentElement;
  }
}

/** Contain focus in the top modal and its live notifications; restore on close. */
export function useModalFocus(ref: RefObject<HTMLElement | null>, open: boolean, dismiss: () => void) {
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  useLayoutEffect(() => {
    const modal = ref.current;
    if (!open || !modal) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initialFocus = () => (modal.querySelector<HTMLElement>('[data-modal-autofocus]') || candidates(modal)[0] || modal).focus();
    const entry = { element: modal, initialFocus, opener };
    if (!stack.length) originalOpener = opener;
    stack.push(entry); refreshInert(); initialFocus();
    const keydown = (event: KeyboardEvent) => {
      if (currentModal() !== entry) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismissRef.current(); }
      if (event.key !== 'Tab') return;
      const nodes = [...candidates(modal), ...ignoredHosts().flatMap(candidates)];
      const index = nodes.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : (index + 1) % nodes.length;
      event.preventDefault(); (nodes[next] || modal).focus();
    };
    const containFocus = (event: FocusEvent) => {
      if (currentModal() === entry && !modal.contains(event.target as Node) && !isIgnored(event.target as Node)) initialFocus();
    };
    document.addEventListener('keydown', keydown, true);
    document.addEventListener('focusin', containFocus);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      document.removeEventListener('focusin', containFocus);
      const wasTop = currentModal() === entry;
      const index = stack.indexOf(entry); if (index >= 0) stack.splice(index, 1);
      refreshInert();
      if (!wasTop) return;
      const top = currentModal();
      if (top) {
        if (opener?.isConnected && top.element.contains(opener)) opener.focus(); else top.initialFocus();
      } else {
        const restore = opener?.isConnected && !opener.closest('[inert]') ? opener : originalOpener;
        if (restore?.isConnected && !restore.closest('[inert]')) restore.focus();
        originalOpener = null;
      }
    };
  }, [open, ref]);
}
