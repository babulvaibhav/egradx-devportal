import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Joins class names, later Tailwind classes winning: what the shadcn components and the copy-in screens use. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
