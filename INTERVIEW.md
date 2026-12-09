# INTERVIEW.md — Pilot Live Chat (Aplicație Management Resurse Cămin)

## 1. Context partener pilot
- **Proiect partener:** Aplicație web live pentru administrarea resurselor unui cămin studențesc (notificări defecțiuni, status echipamente, planificări).
- **URL aplicație live:** https://app-camin-rehearsal.vercel.app
- **Persoană intervievată:** Coleg / Administrator aplicație cămin (rol: administrator aplicație cămin).
- **Data interviului:** 2026-12-07
- **Configurație pilot (minim 10 zile):** 2 agenți reali (`agent@p48.local` — autorul proiectului P48 + `agent2@camin.local` — administratorul aplicației).
- **Acord explicit pilot:** Administratorul aplicației (`https://app-camin-rehearsal.vercel.app`) a confirmat acordul explicit pentru integrarea widget-ului și rularea pilotului live de minim 10 zile (Pasul C — deadline 10 dec 2026).

## 4. Dovezi interviu
- [Dovadă interviu 1 (2026-12-09)](./docs/evidence/interview-proof-1.png)
- [Dovadă interviu 2 (2026-12-09)](./docs/evidence/interview-proof-2.png)

## 2. Rezultatele interviului
- **Tipuri principale de sesizări:**
  1. **Echipamente de rezervat (mașini de spălat / uscat):** rezidenții semnalează defecțiuni, iar echipamentul poate fi scos temporar din funcțiune până la remediere.
  2. **Consumabile:** becuri arse, lipsă detergent etc.
  3. **Obiecte generale:** defecțiuni la uși, geamuri, toalete etc.
- **Canale actuale de comunicare:** E-mail și notificări interne din aplicație.
- **Timp actual de răspuns și remediere:**
  - Timp de răspuns la mesaje: de la câteva ore până la câteva zile (administratorul nu este permanent disponibil).
  - Timp de remediere: variază după gravitate — câteva minute pentru consumabile (ex. bec ars), respectiv câteva zile pentru echipamente complexe (ex. mașină de spălat ce necesită instalator sau echipă tehnică).
- **Prioritizare la preluare:** Tichetele sunt clasificate pe 3 niveluri de prioritate la preluare: `urgentă`, `normală`, `scăzută`.
- **Ce dorește să automatizeze:** Răspunsuri rapide la întrebări frecvente (FAQ / canned responses), pentru a reduce timpul de așteptare al rezidenților și a degreva administratorul de întrebările repetitive.

## 3. Decizii de produs derivate din interviu (pentru P48)
- **Șabloane de răspuns rapid (Canned Responses / FAQ) preconfigurate:**
  - *Echipament defect (mașină spălat/uscat):* confirmare preluare, mențiune privind scoaterea temporară din funcțiune și estimare (1–3 zile dacă necesită echipă tehnică).
  - *Consumabile (bec ars / detergent):* încadrare ca intervenție rapidă (remediere în aceeași zi / câteva minute).
  - *Defecțiune obiecte generale (uși, geamuri, toalete):* solicitare detalii locație (etaj/cameră) și încadrare pe prioritate.
- **Prioritizare / etichetare conversații:** Suport pentru marcarea priorității (`urgentă`, `normală`, `scăzută`) de către agent la preluarea conversației.
- **Coadă persistentă și multi-agent (2 agenți):** Mesajele trimise când administratorul este offline rămân în coadă și pot fi preluate de oricare dintre cei 2 agenți reali.
- **Allowlist origine widget:** Includerea domeniului `https://app-camin-rehearsal.vercel.app` în originea permisă pentru embed-ul `<script>`.
