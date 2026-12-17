export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg
      className="brand__mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="9" fill="currentColor" />
      <path
        d="M9 10.5h8.2c3.9 0 6.3 1.9 6.3 5.2 0 2.4-1.4 4.1-3.8 4.8L24 25h-5.4l-3.8-3.9V25H9V10.5Zm5.1 3.8v3h3c1.2 0 1.9-.6 1.9-1.5s-.7-1.5-1.9-1.5h-3Z"
        fill="#ffffff"
      />
    </svg>
  );
}

export function Brand() {
  return (
    <span className="brand" aria-label="Relay">
      <BrandMark />
      <span className="brand__name">Relay</span>
    </span>
  );
}
