# Name-span repairs (P8.4): partial names and persons read as organisations

Measured 2026-12-29 with `npm run measure:name-fixes` (shipped model, onnxruntime-node, confirmed spans at 0.6). Before = the model's spans; after = with the repairs (src/core/detect/names/fix-spans.ts).

| Set | PERSON n | exact before | exact after | partial before | partial after | stray PERSON spans before | after | ORG n | ORG read as PERSON before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| fictional | 320 | 90.9 % | 97.2 % | 1.9 % | 1.3 % | 3 | 6 | 20 | 15.0 % | 30.0 % |
| CoNLL-2003 test | 1617 | 91.1 % | 91.3 % | 3.8 % | 4.0 % | 75 | 113 | 1661 | 1.6 % | 3.4 % |

## Fictional sentences the repairs changed (first 20)

- Send the invoice to the supplier and copy Arnoldo Walter.
- Send the invoice to the supplier and copy Louis Russel.
- Send the invoice to the supplier and copy Charumati Dhawan.
- Send the invoice to the supplier and copy Chetan Saini.
- Send the invoice to the supplier and copy Simon Frey.
- Alcide Olivier, who works at the depot, will join the call.
- Send the invoice to the supplier and copy Barthélemy Andre.
- Send the invoice to the supplier and copy Xénophon Cousin.
- Send the invoice to the supplier and copy Orlane Picard.
- Send the invoice to the supplier and copy Rebeca Ávalos.
- Send the invoice to the supplier and copy Mercedes Casas.
- Send the invoice to the supplier and copy Sancho Zamora.
- Send the invoice to the supplier and copy Doda Mura.
- Send the invoice to the supplier and copy Zenone Perri.
- Send the invoice to the supplier and copy Andromeda Tacconi.
- Send the invoice to the supplier and copy Trasea Frigo.
- Send the invoice to the supplier and copy Noè Meli.
- Send the invoice to the supplier and copy Cherubino Festa.
- Please plan the rota with Vienna Groen for next week.
- Send the invoice to the supplier and copy Aaltje Kuiper.
