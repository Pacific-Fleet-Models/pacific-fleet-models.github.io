// The controls round the 3D view, the same on the site and on a page of packs. The page itself holds only its name, its
// text and CONFIG; viewer.js gives the controls their work.
"use strict";
(() => {
  const seg = (label, inner, id) => '<div class="seg" role="group" aria-label="' + label + '"' + (id ? ' id="' + id + '"' : "") + ">" + inner + "</div>";
  const air = !!CONFIG.air;
  document.body.classList.toggle("air", air);
  document.querySelector(".bar").insertAdjacentHTML("beforeend",
    seg("Model", "", "fits") +
    seg("Camera", '<button data-cam="q" aria-pressed="false">' + (air ? "Nose" : "Bow") + ' quarter</button><button data-cam="r" aria-pressed="false">' + (air ? "Tail" : "Stern") + ' quarter</button>' +
      '<button data-cam="s" aria-pressed="false">Side</button><button data-cam="t" aria-pressed="false">Top</button>') +
    seg("View", '<button id="water"' + (air ? " hidden" : "") + '>Water</button><button id="gear" hidden>Wheels</button><button id="stores" hidden>Stores</button><button id="props" hidden>Airscrews</button>' +
      '<button id="worn">Weathered</button><button id="spin">Turn</button>'));
  document.getElementById("status").insertAdjacentHTML("afterend",
    '<aside class="card light"><details id="lightBox" open><summary>Light</summary>' +
    '<label for="sunUp">Sun height <output id="sunUpOut" for="sunUp"></output></label><input id="sunUp" type="range" min="3" max="80" step="1">' +
    '<label for="sunFrom">Sun <output id="sunFromOut" for="sunFrom"></output></label><input id="sunFrom" type="range" min="0" max="359" step="1">' +
    '<p class="hint">Drag to turn, scroll or pinch to zoom, right-drag or two fingers to move. Double-click a part to look at it.</p></details></aside>' +
    '<aside class="card data"><details id="spec" open><summary id="specTitle"></summary><dl id="specList"></dl><p id="specNote" hidden></p></details></aside>');
})();
