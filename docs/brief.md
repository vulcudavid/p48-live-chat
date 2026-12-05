# P48 · Live chat de suport cu consolă de agenți

> **Categoria D · Comunități & real-time · Dificultate ★★★★ · Efort estimat ~38h · Runda 2 · 1 student**

**Pe scurt**: Widget de chat încorporabil pe site-ul unei firme reale, cu consolă de agenți: rutare pe competențe și încărcare, prezență, cozi, răspunsuri predefinite, transcrieri, transfer între agenți, conversii în tichet când nu e nimeni online și SLA de prim răspuns.

---

## 1. Input uman obligatoriu
- O firmă reală care răspunde clienților (magazin online, agenție, clinică, pensiune, un coleg cu un proiect live care primește întrebări).
- Widget-ul rulează pe site-ul lor real (sau pe un proiect real al unui coleg) **minim 10 zile**, cu **minim 2 agenți reali** (poți fi tu și colegul).
- Interviu cu persoana care răspunde azi la mesaje: ce întrebări primește, de unde (Facebook, email, telefon), cât de repede răspunde, ce ar vrea să automatizeze.
- Artefacte obligatorii: `INTERVIEW.md` + `PILOT.md` cu conversațiile (anonimizate).

---

## 2. Context real
Clienții scriu pe Messenger, Instagram și email, și așteaptă. Doi oameni răspund din același telefon. Nimeni nu știe câte întrebări rămân fără răspuns, cât durează primul răspuns sau ce întreabă lumea cel mai des.

---

## 3. Cerințe funcționale (must)
- **Widget încorporabil** (un tag `<script>`), cu identificare opțională a vizitatorului, istoric per vizitator (cookie / cont), indicator „agentul scrie”, confirmare de livrare / citire, fișiere.
- **Consola de agenți**: conversații active, coada de așteptare, prezența (`online` / `ocupat` / `pauză`), limita de conversații simultane per agent, răspunsuri predefinite cu variabile, note interne, transfer la alt agent sau departament.
- **Rutare**: pe departament / competență (din pagina de unde scrie vizitatorul sau din întrebarea inițială), pe încărcare (cel mai puțin ocupat), cu fallback în coadă și timp estimat afișat vizitatorului.
- **Offline**: în afara programului sau fără agenți, conversația devine tichet cu email de confirmare; agentul răspunde din consolă și vizitatorul primește email.
- **Transcrieri & istoric**: transcrieri trimise pe email la cerere, evaluarea conversației de către vizitator, căutare în istoric.
- **SLA**: timp de prim răspuns și de rezolvare, alerte către supervizor la depășire, raport pe agent / zi / oră.
- **Analize**: întrebări frecvente (grupare pe cuvinte-cheie), ore de vârf, rata de conversații abandonate.
- **Roluri**: `vizitator`, `agent`, `supervizor`, `admin`.

---

## 4. Cerințe tehnice specifice
- **Transport în timp real (WebSocket)** cu reconectare și resincronizare (mesajele trimise offline se livrează o dată, în ordine); test de ordonare cu mesaje sosite dezordonat.
- **Prezența agenților** este consistentă (un agent deconectat brusc e scos din rutare după un timeout, iar conversațiile lui sunt redistribuite); test cu timp simulat.
- **Izolare & securitate widget**: widget-ul e izolat de pagina gazdă (`iframe` sau `shadow DOM`), **sub 50 KB**, cu încărcare **CSP-friendly**; nu stochează nimic sensibil în `localStorage`.
- **Rutare pură**: rutarea este o funcție pură peste starea agenților și a cozii, testată.

---

## 5. Twist: mesaje în ordine, agenți care dispar și cozi corecte
Chat-ul pare simplu până când vizitatorul trimite 3 mesaje în timp ce reconectează, agentul pică din rețea cu 4 conversații deschise, iar în coadă sunt 6 oameni de 10 minute.

Trebuie implementat:
1. **Ordonare și deduplicare** pe bază de ID de mesaj și secvență per conversație (nu timestamp de client).
2. **Preluarea conversațiilor unui agent deconectat** fără să piardă contextul (vizitatorul vede „te-am transferat la...”).
3. **Coada corectă**: FIFO cu prioritate pentru revenirile aceluiași vizitator și pentru paginile de checkout.
4. **Estimarea timpului de așteptare** învățată din istoricul real.

Totul trebuie să fie demonstrabil cu testele și cu datele din pilot.

---

## 6. Variabilele proiectului
- Firma reală, site-ul și agenții din pilot.
- Departamentele / competențele și regulile de rutare.
- SLA-urile și pragurile de alertă.

---

## 7. Definition of Done (DoD)
- [ ] Widget-ul a rulat pe un site real minim 10 zile, cu conversații reale (`PILOT.md`).
- [ ] Ordonarea și deduplicarea mesajelor au minim 6 teste, inclusiv reconectare.
- [ ] Un agent deconectat e scos din rutare și conversațiile lui sunt preluate (test cu timp simulat).
- [ ] Conversația offline devine tichet și primește răspuns prin email (demonstrabil).
- [ ] Persoana care răspundea înainte a folosit consola; feedback-ul e în `INTERVIEW.md`.

---

## 8. Întrebări de susținere
1. Vizitatorul trimite `"a"`, pică netul, trimite `"b"` și `"c"`, revine: ce ajunge la agent, în ce ordine și de ce o singură dată?
2. Agentul cu 4 conversații își închide laptopul: ce se întâmplă în următoarele 60 de secunde?
3. Cum calculezi „timp estimat de așteptare: 4 minute”?
