import { useLayoutEffect, useRef, type ReactNode } from 'react';

// Follow incoming text only while the reader is already at the latest turn.
export function ProjectMessages({ children }: { children: ReactNode }) {
  const feed = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = feed.current;
    if (!element) return;
    let following = true;
    const remember = () => { following = element.scrollHeight - element.scrollTop - element.clientHeight < 36; };
    const reveal = () => {
      if (following && !element.contains(document.activeElement)) element.scrollTop = element.scrollHeight;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(element.firstElementChild!);
    element.addEventListener('scroll', remember);
    reveal();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', remember);
    };
  }, []);
  return <div className="project-messages" ref={feed} role="region" tabIndex={0} aria-label="Mensajes de la conversación">
    <div>{children}</div>
  </div>;
}
