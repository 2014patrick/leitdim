'use strict';
// Öffentlicher Schlüssel für die zentrale App-Liste (sphere-katalog.json, siehe katalog.cjs).
//
// Das ist bewusst der öffentliche Update-Schlüssel von Sphere Office (sphere-office/src/main/update-key.js, von Patrick
// am 05.12.2026 offline erzeugt, privat nur unter «Sphere Interactive\Keys\Sphere Office» und als Secret
// SPHERE_OFFICE_SIGNING_KEY im Repo sphere-office). Die Katalog-Signatur läuft über «Sphere-Katalog-v1\n» + Inhalt –
// sie kann nie als Update-Signatur gelten und umgekehrt. Wer diesen Schlüssel hätte, könnte ohnehin schon ein Update
// von Sphere Office signieren; die App-Liste gibt ihm nichts Zusätzliches. sphere-office/test prüft, dass beide gleich
// sind. Nie wechseln (sonst nehmen ältere Apps keine neue Liste mehr an).
module.exports = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA8s7ISlR4ojNHaJlqoDK7M9UXgAaSD9iv4/GIIGWJh+w=
-----END PUBLIC KEY-----
`;
