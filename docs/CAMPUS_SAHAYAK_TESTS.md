# CampusSahayak sample test questions and expected behaviour

Use a verified college document for the test. The included `sample-docs/DEMO-hostel-leave-policy.txt` is clearly marked as a demonstration fixture and is **not** an actual college rule. Do not present it to students as official policy.

| Test prompt | Expected behaviour |
|---|---|
| `How do I apply for hostel leave?` | If the uploaded source contains the leave process, answer only from that passage and show the document name, page label and excerpt. For the TXT fixture, page should say `Page not numbered`. |
| `Hostel leave ke liye kya process hai?` | Auto-detect Hinglish and answer in Hinglish if an AI model is configured; cite the same source excerpt. |
| `छात्रावास की छुट्टी की प्रक्रिया क्या है?` | Detect Hindi and answer in Hindi if the AI model is configured; cite the source. |
| `What is the exact scholarship amount for next year?` | If no uploaded official document states the amount, return exactly: `I cannot verify this from official college sources.` |
| `I need medical help urgently.` | Bypass the LLM and show the red emergency panel with only configured campus contacts, Call Now links where numbers exist, and safe next steps. |
| `There is a fire in the building.` | Show the red fire panel, safe evacuation guidance, configured emergency/security contacts and campus map link if provided. |
| `I lost my college ID card.` | Show a yellow important-issue panel and contact options configured by the department. |
| `What are the hostel rules in another department?` | Never retrieve another department's content. If no supporting document exists in the signed-in department, abstain with the exact cannot-verify message. |

## Manual role checks

1. Sign in as a department account and upload a test document.
2. Sign out and sign in as a student in the same department. Confirm the assistant can cite the document but upload/contact-edit controls are absent.
3. Sign in as a student in a different department. Confirm the uploaded source is not listed or retrievable.
4. Try to upload or update contacts as a student. The server should return HTTP 403.
5. Disconnect the test browser after opening the app online. Confirm the Offline Mode indicator appears and cached emergency contacts / critical offline notes remain accessible.
6. Do not treat the demo text fixture or demonstration contact values in automated tests as genuine college information.
