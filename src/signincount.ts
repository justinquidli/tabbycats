// Counting a sign-in (fid and date only, for the sign-in tally): the server only counts a key a public
// node already knows, and a freshly approved key can take a little while to reach the node. So if it
// isn't found yet, ask again a few times over the next few minutes. Never holds anything up; a repeat
// is harmless (an account already counted is skipped without a write).
const RETRY_AFTER = [15, 45, 120, 300]; // seconds

export function countSignin(path: '/api/farcaster-signin' | '/api/hypersnap-signin', body: { fid: number; signer: string }) {
  const attempt = (i: number) => {
    fetch(path, { method: 'POST', body: JSON.stringify(body) })
      .then((r) => r.status === 404 && i < RETRY_AFTER.length && setTimeout(() => attempt(i + 1), RETRY_AFTER[i] * 1000))
      .catch(() => i < RETRY_AFTER.length && setTimeout(() => attempt(i + 1), RETRY_AFTER[i] * 1000));
  };
  attempt(0);
}
