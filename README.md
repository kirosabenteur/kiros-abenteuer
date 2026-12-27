# Kiros Abenteuer

Das Spiel kann direkt im Browser gespielt werden: [Kiros Abenteuer](https://kirosabenteur.github.io/kiros-abenteuer/). GitHub Pages hostet die Einzelspieler-Version.

## Koop-Modus

Der Node.js-Server synchronisiert bis zu vier Spieler sowie Gegner, Schaden und Niederlagen. Jeder Koop-Raum startet mit einem frischen Spielstand; Quests und Inventar bleiben persönlich. Der Einzelspieler-Spielstand wird nicht überschrieben.

Zum lokalen Testen wird Node.js 20 oder neuer benötigt:

```sh
npm start
```

Öffne danach `http://localhost:3000`. Freunde können über den angezeigten Raum-Code beitreten.

Für Koop über das Internet muss der Server auf einem öffentlich erreichbaren Node.js-Host mit HTTPS laufen. GitHub Pages kann den Server nicht ausführen. `npm test` startet die API-Tests.
