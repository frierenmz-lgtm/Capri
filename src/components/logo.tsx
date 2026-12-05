import { cn } from "@/lib/utils";

/**
 * Capri's logo mark: a white "C" speech bubble on a lavender gradient tile
 * (public/logo.svg). Used as the brand mark in the app chrome, the login
 * page and the home page. The app icon PNGs are cut from the same artwork.
 */
export function LogoMark({ className }: { className?: string }) {
  return <img src="/logo.svg" alt="Capri" className={cn("rounded-xl", className)} />;
}
