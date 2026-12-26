# Name-span repairs (P8.4): partial names and persons read as organisations

Measured 2026-12-26 with `npm run measure:name-fixes` (shipped model, onnxruntime-node, confirmed spans at 0.4). Before = the model's spans; after = with the repairs (src/core/detect/names/fix-spans.ts).

| Set | PERSON n | exact before | exact after | partial before | partial after | stray PERSON spans before | after | ORG n | ORG read as PERSON before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| fictional | 320 | 86.9 % | 95.0 % | 3.4 % | 2.8 % | 6 | 7 | 20 | 30.0 % | 35.0 % |
| CoNLL-2003 test | 1617 | 91.1 % | 91.3 % | 3.7 % | 3.8 % | 92 | 122 | 1661 | 2.2 % | 3.6 % |

## Fictional sentences the repairs changed (first 20)

- Send the invoice to the supplier and copy George Todd.
- Send the invoice to the supplier and copy Maya Cartwright.
- Please plan the rota with Swara Agarwal for next week.
- Send the invoice to the supplier and copy Atmananda Shukla.
- Send the invoice to the supplier and copy Charumati Dhawan.
- Send the invoice to the supplier and copy Chetan Saini.
- Please plan the rota with Almine Marchand for next week.
- Send the invoice to the supplier and copy Barthélemy Andre.
- Send the invoice to the supplier and copy Xénophon Cousin.
- Can you write a reference for Thérèse Marchal?
- Can you write a reference for Armance Carpentier?
- Send the invoice to the supplier and copy Rebeca Ávalos.
- Send the invoice to the supplier and copy Mercedes Casas.
- Send the invoice to the supplier and copy Sancho Zamora.
- Send the invoice to the supplier and copy Carolina Aguirre.
- Can you write a reference for Marcela Zúñiga?
- Please plan the rota with Mercurio Pica for next week.
- Please plan the rota with Settimo Ciani for next week.
- Please plan the rota with Pantaleone Chessari for next week.
- Please plan the rota with Fedele Rota for next week.
