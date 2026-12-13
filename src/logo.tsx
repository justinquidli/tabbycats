import { useRace } from './race';

/** The TabbyCats logo: the black cat whenever the app is dark (by the race or by choice), the tabby otherwise */
export function Logo({ className, alt = '' }: { className: string; alt?: string }) {
  const { dark } = useRace();
  return <img className={className} src={dark ? '/pfp-black.png' : '/pfp-2.png'} alt={alt} />;
}
