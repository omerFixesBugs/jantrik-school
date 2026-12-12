# Attendance devices that work with Jantrik

For the sales team. How it works: [devices.md](devices.md); the steps to connect a device:
[setup guide](devices.md#setting-up-a-device).

## Connected live (recommended)

Jantrik receives each punch over the internet as it happens. That needs a **ZKTeco device with
ADMS** (also called "push", "iclock" or "cloud server" in the device menu), **push version 2.x**.

| Device                                                                                          | Status                                                                                                  |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| ZKTeco **MB360** (face, fingerprint, card)                                                      | Works with ADMS                                                                                         |
| Other ZKTeco attendance terminals with ADMS / push 2.x in their menu (time-attendance firmware) | Expected to work: the same protocol. Check the menu has "Cloud Server Setting" or "ADMS" before selling |

**Not supported live:** ZKTeco access-control firmware that speaks push **3.x** only, and devices
from other makers that have no ADMS. Both can still be used with a file (below).

**Before promising a model we have not seen:** ask for a photo of its menu: **Comm. → Cloud Server
Setting** (or **ADMS**) must be there. On the first device of a new model, the checks in
[devices.md → Verify on the real device](devices.md#verify-on-the-real-device) apply.

## Without ADMS (file import)

A device with no ADMS (or no internet) can still be used: add it in Jantrik as **No ADMS (file
import only)**; the office exports its attendance log to a USB stick and uploads the file on
**Devices → Import a log file**. Jantrik reads ZKTeco's `attlog.dat`, or a CSV or Excel (`.xlsx`)
file with a user ID column and the date and time, from any maker's software. It shows what the
file holds before storing anything (new punches, ones it has already, IDs nobody has), never
stores a punch twice, and works out attendance from the last 31 days as for live punches; a day
marked by hand stays as it is. What needs ADMS: punches as they happen, the entry, exit and
absence SMS, and sending people's names to the device. (Draft for the owner, follow-up 3:
[devices.md → Importing a log file](devices.md#importing-a-log-file).)

## Questions a customer asks

- **Internet:** the device needs a network cable or Wi-Fi with internet; no PC or software at the
  institute.
- **Fingerprints and faces** stay on the device; Jantrik never receives them, only who punched and
  when.
- **More than one device** per institute is fine (one per gate, a staff room device).
