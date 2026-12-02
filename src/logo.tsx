import { useRace } from './race';

/** The TabbyCats logo: the tabby, or the black cat while Hypersnap leads the sign-ins */
export function Logo({ className, alt = '' }: { className: string; alt?: string }) {
  const { black } = useRace();
  return <img className={className} src={black ? '/pfp-black.png' : '/pfp-2.png'} alt={alt} />;
}
