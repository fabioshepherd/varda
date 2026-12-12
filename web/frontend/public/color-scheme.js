// Chiaro/scuro come il browser: classe e data-theme su <html> prima del primo disegno
// (nessun lampo del tema sbagliato) e di nuovo a ogni cambio del sistema, senza ricaricare.
// File esterno e non inline: resta compatibile con una CSP senza 'unsafe-inline'.
(function () {
  var media = window.matchMedia("(prefers-color-scheme: dark)");
  var root = document.documentElement;
  function apply() {
    var scheme = media.matches ? "dark" : "light";
    root.classList.remove(scheme === "dark" ? "light" : "dark");
    root.classList.add(scheme);
    root.setAttribute("data-theme", scheme);
  }
  apply();
  media.addEventListener("change", apply);
})();
