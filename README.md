# VARCO | WFEO Hackathon Project

The app we want to build aims to improve navigation for people with disabilities or reduced mobility. It uses images collected through Mapillary and 2 AIs to detect potential blockages and obstacles, such as damaged sidewalks, missing ramps or difficult crossings. The detected information is linked to the street network through geographic data, making it possible to build an accessibility map and find safer routes that suit users' needs.

AI 1 Image Screening (Google Decision): quickly analyses the Mapillary images and decides whether they are useful enough for an accessibility analysis. It discards the irrelevant ones and keeps the relevant or doubtful ones.

AI 2 Accessibility Analysis (Gemma 4 27B): analyses the selected images in more depth, detecting potential architectural barriers such as damaged sidewalks, obstacles, ramps, stairs, crossings and walkability problems.


## Repository structure

```
frontend/   Next.js + MapLibre (Vercel, Root Directory = frontend)
backend/    local AI pipeline, Supabase migrations, API (Vercel, Root Directory = backend)
```

Architecture:

### Frontend (Vercel)

Next.js + React + MapLibre
- Interactive map
- Destination input
- Route display
- Barriers/obstacles


### Backend/API (Vercel)
- API to request routes
- Accessibility data retrieval
- Database queries
- Routing computation or request


### Cloud database (Supabase)

PostgreSQL + PostGIS
- Images and coordinates
- Detected barriers
- Segments
- Accessibility scores

# Workflow

[![](https://mermaid.ink/img/pako:eNplkt1y00AMhV9Fo9smpc5Pm2QYmCaBkNI0IW6HGbxcKGvV1WDvZtZroGn7LrwF9_BijDcEQrjU6tPRkbQPqG3KOMDb3H7Rd-Q8XI-VUwYA4DxRuCStbe4JZrSWPCd3r_AjNJsvYJgoHNsvJreUghQFZWIEjmCyiBV-3GkMAzuqWfJUsv-d2-VHIT9OFJ5PIYImTAvKGGLtmI2Y7PnKPXsxsTbLGcaspRRrDiTGQeLVg8Kl5PyZzIZeKnzapV_V6cepcxyS_hFeJwpjTc7bPaNbbPkHmtQQ57wRa_g_7sZodp7EPMKb2ruhXEo5MDYJxqbb2VrQhHOtuSxlJbn4e6iL7ksptyNyURB0oHU23Gv2ZquwLzoNTxfJbtqCjbewIueE3b7RiwC-TRTOK7-uPFzE86vQa0SeM-uE4Md3iPkzO_E_v9XByJpbSdloPhjlbRC7TBRO2OZWUy6bDR3u5jJQs0ThjLy-E5PBPJ4dSM0CdFWvt1rTikoOpha29Jnj-N0lHEEdTKbxQeVVqJyH61lXq9PeQn9-23MyD-ii3pKt_L_o4WzvEoU3no3n3dde1icL_NBJmjG85xWcr9d7DZYBjOvtOsnEMBzBmEsv5r-txFsv-y0X4ek6Ubhgp60rLWhrSslyoX9-5Ra8SRQOf18YnkHMWX11Ae3Eiz78dtfbGXbhzTbEBmZOUhx4V3EDC3YF1SE-1JhCf8cFKxyAQsdp9bWZkvvU1Da3TqEyT9jANZkP1hY7CWer7A4Ht5SX3MBqnZLnsVDm6C_CJmU3spXxOGi3gwQOHvArDlpR5_gsOjuLeidRt99v9U4beI-DZqfXO-72e-2o1W6ddLun0VMDN6FrdNxrd3tRp9_vnnS7_V7n9OkXSdh8uA?type=png)](https://mermaid.live/edit?utm_medium=main_menu&utm_source=mermaid_live_editor#pako:eNplklFTGkEMx79KJq-CBUWhTKcdAUtREeR0OtNbH8JePDO922X29mxF-S5-i763X6xzS2kpPmbzyz__JPuE2iaMXbzL7Dd9T87D9UA5ZQAATmKFM9LaZp5gTAvJMnKPCm-hXn8PvVjhwH4zmaUEJM8pFSOwB8NppPB2o9ELbL9iyVPB_k9uk--H_CBWeDKCJtRhlFPKEGnHbMSk7-buzfuhtWnGMGAthVizIzEIEqdPCmeS8QOZJX1QuNqkT6v088g5Dkn_DB9jhZEm5-2W0TU2-wsNK4gzXoo1_Iq7MZqdJzHP8KnybiiTQnaMDYOx0Xq2A6jDidZcFDKXTPwjVEWPhRTrETnPCVpw0O5tNfu0VtgWHYWns3gzbc7GW5iTc8Ju2-hZAM9jhZPSL0oPZ9HkMvTqk-fUOiH4-QMifmAn_tdLFfStuZOEjeadUc6D2EWscMg2s5oyWS5pdzcXgRrHCsfk9b2YFCbReEdqHKDLar3lguZUcDA1tYVPHUdXF7AHVTAcRTuVl6FyEq5nXaVOWwv99bLlZBLQabUlW_r_0d3ZrmKFN56N583XnlUnC3zPSZIyfOY5nCwWWw1mAYyq7TpJxTDswYALL-bVVqK1l-2W0_B0HSucstPWFRa0NYWkmdB_v3IN3sQKe38uDG8g4rS6uoB24kXvfrvr9Qyb8GYdYg1TJwl2vSu5hjm7nKoQnypMob_nnBV2QaHjpPxeT8h9rWubWadQmRXWcEHmi7X5RsLZMr3H7h1lBdewXCTkeSCUOvqHsEnY9W1pPHZbQQG7T_gdu4fNxn6j3Wi2j1udg7edVruGj9htHe03DpuHx432QbvRaRy3jlc1XIaejf1O-2j1GxZdeZA)

## License

The code is released under the [MIT License](LICENSE).

The data the project works with keeps its own license:

- map data (street network, addresses, map tiles and the municipal boundaries in `backend/OrangePI/*/confini/`):
  © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the
  [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/);
- street-level photos: [Mapillary](https://www.mapillary.com), under
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). They are not included in this repository.
