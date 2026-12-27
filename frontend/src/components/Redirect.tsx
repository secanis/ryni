import { createEffect } from 'solid-js';
import { useNavigate } from '@solidjs/router';

// Declarative redirect helper for Solid Router 2 (which has no <Navigate>).
export default function Redirect(props: { href: string }) {
  const navigate = useNavigate();
  createEffect(
    () => props.href,
    (href) => {
      void navigate(href, { replace: true });
    },
  );
  return null;
}
