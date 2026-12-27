# Attendance devices that work with Jantrik

For institutes choosing a device, and for the sales team. How Jantrik uses devices:
[devices.md](devices.md); the steps to connect one: [setup guide](devices.md#setting-up-a-device).

**In short:**

- **Live, as people punch:** a ZKTeco device with **ADMS** and the **attendance (TA) push**
  firmware. Jantrik gets each punch within seconds and can send entry, exit and absence SMS.
- **From a file:** any device whose attendance log can be saved to a USB stick (ZKTeco's log file,
  or a CSV or Excel file from any maker's software). The office uploads it; no live SMS.
- **A card reader on the office PC (planned):** a cheap USB card reader and a full-screen page.
  See [The USB reader for the card kiosk](#the-usb-reader-for-the-card-kiosk) and the plan,
  [phase2.md → Item 9](plans/phase2.md#item-9-card-punch-kiosk-usb-rfid-reader).
- **Hikvision face and card terminals, live (built, not yet tried on a terminal):** the terminal
  posts each event to Jantrik (HTTP Listening, with a key and a password Jantrik makes). See
  [Hikvision](#hikvision) below.

**No real device has been tested with Jantrik yet** (devices.md: everything was built against a
simulator). Until the first one is, every model below is "expected to work" from its maker's
papers, not proven. The checks on the first real device: [devices.md → Verify on the real
device](devices.md#verify-on-the-real-device).

**About the sources.** Each claim below links to where it comes from. "ZKTeco" means a document
ZKTeco wrote (some are copies kept on a seller's website, and say so). "Third party" means a
seller or software company describing someone else's device: useful, not proof.

## Live: ZKTeco with ADMS (attendance push)

The device calls Jantrik over the internet whenever someone punches: no PC, no software and no
fixed IP address at the institute. ZKTeco calls this **ADMS**; the device menu calls it **Cloud
Server Setting** (on some models **ADMS**). Jantrik speaks ZKTeco's **attendance** push protocol,
version 2.x ([devices.md → The protocol](devices.md#the-protocol)).

### Models

On most of these models **ADMS is an optional function**: the same model is sold with and
without it. So the model name alone is never enough: the unit you buy must show Cloud Server
Setting (or ADMS) in its menu, with the attendance firmware (next section).

| Model                       | What the sources say                                                                                                                                                                                                                                                                                                                                                                        | Check before buying                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| MB360                       | ADMS among the optional functions; ID or IC cards optional ([ZKTeco datasheet V2.0, 2021](https://storage.googleapis.com/zkteco_website_bucket/MB_360_3a24399956/MB_360_3a24399956.pdf))                                                                                                                                                                                                    | the menu; the firmware                              |
| MB10, MB20, MB160, MB460    | "MB Series" is in ZKTeco's list of devices for the attendance push ([ZKTeco, PUSH protocol introduction, 2020, copy on a seller's help site](https://tecnosinergia.zendesk.com/hc/es/article_attachments/4418453804187)). MB160: a time-attendance software company says it has ADMS built in (third party, [ClockIt](https://get.clockit.io/zkteco/zkteco-mb160))                          | the menu; the firmware                              |
| K14 Pro                     | ADMS optional; ID cards standard, IC cards optional; user IDs up to 9 digits ([ZKTeco datasheet V2.0, 2021, copy on a seller's site](https://cdn.shopify.com/s/files/1/0193/4173/8048/files/K14-Pro.pdf))                                                                                                                                                                                   | the menu                                            |
| K40 Pro                     | ADMS optional, with ID or IC cards; user IDs up to 9 digits ([ZKTeco India leaflet, copy on a seller's site](https://cdn.zkteco-store.ru/wp-content/uploads/2023/01/K40Pro_Leaflet.pdf))                                                                                                                                                                                                    | the menu                                            |
| K50 Pro                     | No ZKTeco document found. Sellers offer a variant with "ADMS" in its name                                                                                                                                                                                                                                                                                                                   | the menu: ask the seller for a photo                |
| iClock series               | iClock360: ADMS optional ([zkteco.com](https://www.zkteco.com/en/iClock_Series/iClock360)); "iClock Series" is in ZKTeco's attendance push list ([ZKTeco, PUSH protocol introduction](https://tecnosinergia.zendesk.com/hc/es/article_attachments/4418453804187))                                                                                                                           | the menu                                            |
| uFace series                | In ZKTeco's attendance push list ([ZKTeco, PUSH protocol introduction](https://tecnosinergia.zendesk.com/hc/es/article_attachments/4418453804187))                                                                                                                                                                                                                                          | the menu                                            |
| SpeedFace-V5L               | ADMS standard; works with ZKBio CVAccess (AC push) or ZKBio Time (TA push), with an "AC Push and TA Push Protocol Switch"; ID 125 kHz and IC 13.56 MHz cards optional ([zkteco.com](https://www.zkteco.com/en/SpeedFaceSeries/SpeedFace-V5L-Series))                                                                                                                                        | that it is set to **TA push**                       |
| SpeedFace-V4L               | ADMS among the standard functions, with access-control features ([ZKTeco datasheet V1.0, 2020, copy on a seller's site](https://fiesa.com.ar/descargas/ZKTeco/Manuales/SpeedFaceSeries/SpeedFaceV4LDataSheet.pdf)); a time-attendance software company lists it as ADMS (third party, [ClockIt](https://get.clockit.io/en/zkteco/zkteco-speedface-v4l)). Which push it speaks is not stated | that it has the **attendance** firmware             |
| F18, F19                    | ZKTeco lists F18-S and F19-S under the **access-control** push ([ZKTeco, PUSH protocol introduction](https://tecnosinergia.zendesk.com/hc/es/article_attachments/4418453804187)): **not supported live** unless the seller supplies the attendance firmware. Use a file                                                                                                                     | attendance firmware, or plan on file import         |
| F22                         | ADMS listed; the software named is ZKBio Access IVS, an access-control program; ID or Mifare cards optional ([zkteco.com](https://www.zkteco.com/en/FSeries/F22)). Probably the access-control push                                                                                                                                                                                         | attendance firmware, or plan on file import         |
| ProFace X                   | ZKTeco lists it under the access-control push ([ZKTeco, PUSH protocol introduction](https://tecnosinergia.zendesk.com/hc/es/article_attachments/4418453804187)); a software company lists it as ADMS (third party, [ClockIt](https://get.clockit.io/zkteco/zkteco-proface-x))                                                                                                               | attendance firmware                                 |
| Any other ZKTeco attendance | Expected to work when its menu has Cloud Server Setting (or ADMS) and it runs the attendance firmware: the same protocol                                                                                                                                                                                                                                                                    | a photo of the menu before promising it to a client |

### Attendance push or access-control push

ZKTeco makes two push protocols, and "ADMS" in a seller's listing can mean either. ZKTeco's own
note says the two must be told apart ("it is necessary to distinguish the attendance firmware and
access control firmware") ([ZKTeco, PUSH protocol
introduction](https://tecnosinergia.zendesk.com/hc/es/article_attachments/4418453804187)).

|                      | Attendance push (TA push): **works**                      | Access-control push (AC push): **does not work live**                                 |
| -------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ZKTeco's software    | BioTime, ZKBio Time                                       | ZKBioSecurity, ZKBio CVAccess, ZKBio Access                                           |
| What the device does | sends attendance records (`/iclock/cdata`, push 2.x)      | registers and sends door events (`/iclock/registry`, `rtlog`, push 3.x)               |
| ZKTeco's examples    | attendance terminals: MB, iClock, uFace series and others | access terminals and panels: F18-S, F19-S, ProFace X, inBio Pro, C3 Pro               |
| What to ask          | "Does it come with the T&A (BioTime) firmware?"           | "Can you load the T&A firmware?" If not, use [file import](#from-a-file-without-adms) |

Some newer models switch between the two in the menu (SpeedFace-V5L, above): set it to TA push.
After it is connected, Jantrik records the push version the device reports, so support can see
which one it speaks (devices.md → The protocol). A device on the access-control push may never
show "connected" in Jantrik's setup guide, or show it and send no punches.

### What to enter on the device

**Menu → Comm. → Cloud Server Setting** (ADMS on some models): the server address and port, then
the device shows a connected icon in the top right of its standby screen
([ZKTeco, SpeedFace-V5L quick start guide](https://d1agmp9y4cki1i.cloudfront.net/files/20230404/SpeedFace-V5L%2BQuick%2BStart%2BGuide%2BV1.0.pdf)).

- **Server address and port:** copy them from Jantrik's setup guide for that device (Attendance →
  Devices → the device). On Jantrik's servers this is `device.<Jantrik's domain>`, port **4080**,
  plain HTTP ([deploy.md](deploy.md)).
- **Enable Domain Name** on for a name, off for an IP address; **HTTPS** off; **Proxy Server** off.
- **Time zone** GMT+6, and the device's serial number must match the one typed into Jantrik.

All nine steps, with the BOTH-direction setting: [devices.md → Setting up a
device](devices.md#setting-up-a-device).

## From a file (without ADMS)

For a device with no ADMS, an access-control device, another maker's device, or days when an ADMS
device's punches did not arrive. Full rules: [devices.md → Importing a log
file](devices.md#importing-a-log-file).

1. In Jantrik, add the device with **How it connects: No ADMS (file import only)**.
2. On the device, save the attendance log to a USB stick from its USB or data menu (the name
   differs by model: check the device's manual, which also lists the stick formats it reads).
3. In Jantrik, **Attendance → Devices → Import a log file**, choose the device and the file.

**What the import accepts:** ZKTeco's attendance log file (often named like `1_attlog.dat`;
Jantrik recognises it by what is inside, not by its name), or a CSV or Excel (`.xlsx`) file with
a user ID column and the date and time, from any maker's software. At most 8 MB and the last 30
days. It shows what the file holds before storing anything, never stores a punch twice, and a day
marked by hand stays as it is. **What needs ADMS instead:** punches as they happen, the entry,
exit and absence SMS, and sending names to the device.

## Before buying: the checklist

1. **Cloud Server Setting (or ADMS) in the menu** of the unit itself: ask the seller for a photo
   of that screen. "ADMS optional" in a datasheet means it may be missing.
2. **The attendance (TA, BioTime) firmware**, not the access-control one. Ask in writing.
3. **A network port (LAN) or Wi-Fi where the device will hang**, with internet, and a power socket
   for its adapter. Wi-Fi is an optional extra on several models (MB360, K40 Pro, SpeedFace-V5L:
   sources above).
4. **The card type, if cards are used:** EM 125 kHz ("ID card") or Mifare 13.56 MHz ("IC card").
   The device's card module and the cards must be the same type, and so must the USB reader of a
   card kiosk (below). On many models the card module is an option chosen when ordering.
5. **Capacity:** users, fingerprints, faces and records, above the institute's numbers with room
   to grow (for example, SpeedFace-V5L: 10,000 users and faces, 200,000 records,
   [zkteco.com](https://www.zkteco.com/en/SpeedFaceSeries/SpeedFace-V5L-Series)).
6. **User IDs:** Jantrik gives each person a number of 3 to 9 digits (devices.md → Device IDs);
   the device must accept that length (K14 Pro and K40 Pro: up to 9 digits, sources above).
7. **Names show in English on the device.** Devices cannot draw Bangla, so Jantrik sends the
   English name (at most 24 letters), else the student code.
8. **The firmware version**, written on the invoice, and how the seller updates it if needed.
   Jantrik never updates a device.

## Questions a customer asks

- **Internet:** the device needs a network cable or Wi-Fi with internet; no PC or software at the
  institute.
- **Fingerprints and faces** stay on the device; Jantrik never receives them, only who punched and
  when (devices.md → Biometric data never lands anywhere).
- **More than one device** per institute is fine (one per gate, a staff room device), and the
  same person has the same ID on each.

## The USB reader for the card kiosk

Planned (item 9, not built yet): an office PC or tablet with a full-screen Jantrik page and a USB
card reader, for institutes that want cards without a ZKTeco device.

- **A keyboard-type reader (USB HID, "keyboard emulation"):** it types the card's number and
  presses Enter, as if someone typed it, so no driver is needed. Reader makers describe exactly
  this (third party: [Olimex](https://www.olimex.com/dev/mod-rfid125.html) "Emulates USB keyboard
  (HID)"; [Inveo](https://docs.inveo.com.pl/en/rfid/pocket/manual/), whose reader can add Enter
  after the number).
- **The same frequency as the cards:** an EM 125 kHz reader for EM (ID) cards, a 13.56 MHz reader
  for Mifare (IC) cards.
- **The number format:** readers can type the number in hex or in decimal (for example the tag
  `A6-0A-9D-95` as the 10 digits `2785713557`), set with the maker's tool or setting cards
  ([Inveo manual](https://docs.inveo.com.pl/en/rfid/pocket/manual/)). Jantrik expects decimal
  digits by default; a hex reader is set once on the kiosk page.
- **The number may differ between machines.** There is no standard way to turn a card into a
  number: EM cards carry 40 bits and devices show them in different ways (third party,
  [Suprema](https://support.supremainc.com/en/support/solutions/articles/24000040584--biostar-2-how-to-indicate-em4100-card-on-suprema-products)),
  and "there is no recommendation how to turn the array of bytes into an integer" for Mifare
  (third party, [Digital ID](https://digitalidassist.freshdesk.com/support/solutions/articles/47001129673-mifare-uid-explanation)).
  So a ZKTeco device, the USB reader and the number printed on the card may all disagree. The
  kiosk stores the number its own reader types; cards are best assigned by tapping them on the
  kiosk (the plan, item 9).

## Hikvision

Hikvision face and card terminals (Hikvision's attendance slides list the DS-K1T671, DS-K1T673,
DS-K1T341A, DS-K1T341B, DS-K1T343 and DS-K1A340; sources in
[phase2.md → Item 10](plans/phase2.md#item-10-hikvision-access-control-terminals-isapi-event-push))
can post each access event to Jantrik over the internet, as a ZKTeco device does with ADMS: no
PC, no software and no fixed IP address at the institute. Hikvision calls it **HTTP Listening**
(ISAPI). Built in phase 2, item 10a
([devices.md → Hikvision terminals](devices.md#hikvision-terminals)); **no Hikvision terminal
has been tried yet**, so everything here is "expected to work" from Hikvision's guide, one
terminal's manual and third-party reports.

- Jantrik gets who punched, when and how (face, card or fingerprint): entry, exit and absence SMS
  work as with ZKTeco. Pictures, names and card numbers are never kept; the setup turns picture
  upload off.
- Jantrik sends nothing to a Hikvision terminal: people are added on the terminal (or with
  Hikvision's software) with **Employee ID** = their Jantrik device ID, from the people screen or
  its CSV.
- The terminal needs **MD5 digest** authentication in its HTTP Listening settings (Jantrik makes
  the user name and password); one that cannot do it is not supported.
- HTTPS on port 443 where the terminal offers it (once Jantrik's server serves it), else plain HTTP
  on Jantrik's device port.
- Missed events: whether a terminal posts the events it kept while offline is checked on the
  first one; if not, its USB export (CSV or Excel with the ID and the time) can be imported
  ([From a file](#from-a-file-without-adms)).

### Before buying a Hikvision terminal

1. **HTTP Listening in the terminal's web menu** (Configuration → Network → Network Service →
   HTTP(S) → HTTP Listening on a DS-K1T341A), with **JSON or XML** events and **MD5digest**
   authentication: ask the seller for a photo of that page.
2. **The firmware version**, written on the invoice.
3. **The card type, if cards are used:** EM 125 kHz or Mifare 13.56 MHz, the cards the same type.
4. **Capacity:** faces, cards, fingerprints and events above the institute's numbers (a
   DS-K1T341A: 3,000 faces, cards and fingerprints and 150,000 events).
5. **An Employee ID field that takes digits:** Jantrik's IDs are 3 to 9 digits, never starting
   with 0.
6. **Time zone and NTP settings** (GMT+6, time from the internet).
7. **A network port (LAN) or Wi-Fi where it will hang**, with internet, and power.

### Verify on the first terminal

The checks when the first one arrives: [devices.md → Hikvision terminals → Verify on the first
terminal](devices.md#verify-on-the-first-terminal). In short: the menu path and JSON or XML; that
it answers Jantrik's digest challenge and takes the user name (10 characters), the password (16)
and the URL (27); the event codes for face, card and fingerprint and the attendance status
values; heartbeats; events missed while offline; picture upload off; HTTPS once served.
