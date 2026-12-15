export function Logo({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M6.5 4.5C6.5 3.39543 7.39543 2.5 8.5 2.5H16.6716C17.202 2.5 17.7107 2.71071 18.0858 3.08579L21.9142 6.91421C22.2893 7.28929 22.5 7.79799 22.5 8.32843V22.5C22.5 23.6046 21.6046 24.5 20.5 24.5H8.5C7.39543 24.5 6.5 23.6046 6.5 22.5V4.5Z"
        className="stroke-slate-900 dark:stroke-slate-100"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M16.5 2.8V7C16.5 7.55228 16.9477 8 17.5 8H22.2"
        className="stroke-slate-900 dark:stroke-slate-100"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10 12.5H18.5"
        className="stroke-blue-600 dark:stroke-blue-400"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path
        d="M10 16.25H16.5"
        className="stroke-slate-500 dark:stroke-slate-400"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M10 20H14"
        className="stroke-slate-400 dark:stroke-slate-500"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}
