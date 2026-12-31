# The Cities We Deserve

AEC Hackathon 2026.

A city game on the real map of inner Copenhagen. You run the city for four years: spend the city fund on homes,
power, water, transport and services, set the taxes, and see what each decision does to the people who live there.
Win the vote at the end to stay in office.

Opening the link starts the game: no sign-up and nothing to choose. The city saves itself in the browser (IndexedDB)
and opens again on the next visit. There is one city per device, open in one tab at a time, and it never leaves the
device. **New city** in the top bar starts over.

## Play

```
cd src/TCWD.Client
npm install
npm run dev
```

- **City hall** (left) lists what needs attention, with a button that opens the right tool, and the goals that pay grants.
- **Top bar** shows the fund, people, approval, electricity, water and commute. Click a figure for its detail.
- **Build bar** (bottom) holds everything you can build. Before you click, the chip shows the price, the opening month
  and the expected effect. Afterwards, **Results** compares the figures before and after.
- **Cost-benefit analysis** says what every €1 spent gives back over 30 years, for the city fund and for people and
  the climate. You see the forecast before you build and the measured version once it is open. The values it uses
  (time, CO₂, cuts avoided and so on) are in `APPRAISAL` in `src/sim/config.ts`.
- **Map** colours the city by traffic, power, water, free land and more.

One simulated day stands for a typical day of one month, so the seasons matter: electricity is tightest in winter
evenings and water in late summer. If supply or a local station falls short, districts are cut off, businesses lose
trade, people leave and approval drops.

You lose early if the fund stays overdrawn for six months, or approval stays below 25% for six months.

## How it works

- `src/sim` is the simulation: plain TypeScript, no DOM, runs in a Web Worker. The same seed and commands always give
  the same city. `config.ts` holds every price, rate and rating.
  - `utilities/` electricity and water: demand, dispatch, storage, local stations, cuts, 12-month outlook
  - `economy/` taxes, transfers, running costs, loans
  - `game/` approval, goals, advice, events, election
  - `agents/`, `network/`, `traffic/`, `transit/`, `land/` people, streets, trips, lines, buildings
- `src/rendering/city` draws the city with three.js.
- `src/ui/city` is the interface. Its rules are in `.interface-design/system.md`.

```
npm test        # simulation tests
npm run lint
npm run build
```

The server in `server/` sends the built game and fills in the address for link previews (`public/social.jpg` is the
picture they show).

Prices and rates are rounded, plausible values for a Danish city, not official figures. Street, building and rail data
© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
