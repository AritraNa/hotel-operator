# Azzurro Hotel Operator

A local Next.js control desk and Node.js operator for the pretend hotel day. The browser shows rooms, bookings, guest messages, notices, and a decision log. Floors appear from 4 at the top to 1 at the bottom; occupied rooms show separate guest-name and booking-ID labels. If either value is missing from the API, its label says so. The worker polls the hotel API and uses its assign, clean, repair, and reply actions. A manual action panel is available for unusual notices.

## Setup

1. Run `npm install` in this folder.
2. Copy `.env.example` to `.env.local` and put the private hotel key in `HOTEL_API_KEY`. Keep `.env.local` private; it is gitignored. Do not use a `NEXT_PUBLIC_` variable for the key.
3. Run `npm run dev` and open `http://localhost:3000`.
4. Start a practice or final day on the hotel page, then click **Start operator** immediately. The dashboard does not start a day.

The operator and dashboard run on your computer. Keep the Next.js server running throughout the hotel day. **Pause operator** stops its worker; starting again resumes its saved event position. A finished day resets saved state when the next operator run starts. Runtime data is stored in gitignored `.runtime/`.

## Decisions

- Assign an arriving guest a free, clean room of the booked size or larger. Step-free requests stay on floor 1. Explicit floor and room preferences in booking comments affect ranking; a requested room has a suitable fallback if unavailable.
- Request cleaning for every vacant dirty room. Occupied rooms are never sent to cleaning.
- Classify and answer guest messages, escalate safety or money-back requests, and queue room repairs for the single repair person.
- Interpret clear room-specific notices for repair, cleaning, closure, or relocation. The notice stays on screen for any instruction that needs human judgment; use the manual controls during the run.
- For a notice that needs human judgment, record a review note after taking any required hotel API action. A review note is local documentation and does not change the hotel system by itself.
- Pace all API calls across the worker and manual controls below five requests per second.

The key is only read by server-side code. No live practice or final run is started by installing or opening the app.
