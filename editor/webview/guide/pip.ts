// Pip, the buddy. Moods are CSS classes on the svg: m-point, m-cheer, m-worry, m-think (see guide.css).
export const PIP_SVG = `
<svg id="pip" viewBox="0 0 64 64" role="img" aria-label="Pip, your guide">
  <ellipse class="p-shadow" cx="32" cy="60" rx="15" ry="3"/>
  <g class="p-bob">
    <line class="p-ant" x1="32" y1="11" x2="32" y2="4"/>
    <circle class="p-tip" cx="32" cy="4" r="3"/>
    <rect class="p-foot" x="20" y="48" width="8" height="7" rx="3"/>
    <rect class="p-foot" x="36" y="48" width="8" height="7" rx="3"/>
    <path class="p-arm" d="M50 32 q8 -1 9 -9"/>
    <rect class="p-shell" x="12" y="11" width="40" height="40" rx="15"/>
    <rect class="p-visor" x="17" y="19" width="30" height="17" rx="8"/>
    <g class="p-eyes"><circle class="p-eye" cx="26" cy="27.5" r="3.2"/><circle class="p-eye" cx="38" cy="27.5" r="3.2"/></g>
  </g>
</svg>`;
