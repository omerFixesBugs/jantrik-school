# Jantrik School: the platform admin guide, sign-up (DRAFT)

> **DRAFT for the owner's review.** Written on 1 Jan 2027 from the code of self-serve step 6c
> (the platform's sign-up pages), not yet walked through on a live server. For Jantrik's own
> staff (platform admins), not for institutes. Words in [brackets] are the platform's Bangla
> labels. How an institute signs itself up: [sign-up.md](sign-up.md).

This part covers the website's sign-up: whether institutes may sign themselves up, and the
requests that wait for an admin. You sign in to the platform as always (a password, then the
authenticator app).

## 1. The sign-up settings

**Settings** [সেটিংস] → **Sign-up from the website** [ওয়েবসাইট থেকে সাইন আপ].

- **Sign-up** [সাইন আপ], one of three:
  - **Open** [খোলা]: anyone may sign up; the institute is made at once, up to the daily cap.
  - **Needs approval** [অনুমোদন লাগবে]: anyone may ask; every sign-up waits for an admin.
  - **Closed** [বন্ধ]: the sign-up page says sign-up is closed. This is how Jantrik starts.
- **Sign-ups a day without approval** [অনুমোদন ছাড়া দিনে কয়টি সাইন আপ], 0 to 1,000. Past it,
  the day's next sign-ups wait for approval. So do a 4th and later sign-up from one internet
  address in a day.
- **Save** [সংরক্ষণ করুন]. The audit records both values, before and after.

While the approved Terms of Service are not published yet, the card says so and sign-up can only
stay **Closed**; the daily cap can still be changed. Jantrik publishes the approved Terms in a
release of the app; after it, Open and Needs approval can be chosen.

## 2. The sign-up requests

**Sign-up requests** [সাইন আপের আবেদন] in the navigation. **Show** [দেখান] picks which:

| Choice                     | What it lists                                                           |
| -------------------------- | ----------------------------------------------------------------------- |
| **Waiting** [অপেক্ষায়]    | Sign-ups waiting for an admin (shown first)                             |
| **Rejected** [নাকচ]        | Requests an admin rejected, with the reason                             |
| **Abandoned** [বাদ পড়েছে] | Requests that waited 90 days, or whose link name or type went meanwhile |
| **Unfinished** [শেষ হয়নি] | Institutes still being made; the nightly job finishes them              |
| **Completed** [সম্পন্ন]    | Institutes made, with a link to each                                    |

Each request shows when it came, the phone **masked** (`017•••••678`; no call is needed: the
approval reaches the person by SMS), the language, the institute's two names, its type and students, its
link name, its modules, why it waits (sign-up needs approval; many sign-ups from one address; the
day's cap reached) and the Terms version the person accepted. An older version is marked; it is
still valid.

### 2.1 Approve

**Approve** [অনুমোদন দিন] on a waiting request, then **Approve** in the box.

- The institute is made now, with the modules, students and type the person chose, and its free
  trial starts today. You cannot change those here.
- The owner gets an SMS in their language: "Your institute is ready. Sign in at … with a login
  code." They sign in with a login code, as anyone does.
- **Another link name** [অন্য লিংক-নাম]: only when the request's own is taken (the request says
  so: a waiting request holds its name for 7 days only). Leave it empty to keep the person's. The
  audit records the change.
- Refusals you may see: someone already decided it (the list is read again); the link name is
  taken (pick another, or reject); the type is no longer offered (reject); the phone owns an
  institute already (one free trial per phone: reject, or first grant that institute's phone
  another trial, 2.3).

### 2.2 Reject

**Reject** [নাকচ করুন], a **reason** [কারণ] of 3 to 500 characters, then **Reject**. The reason
is kept for Jantrik (on the request and in the audit). The person gets an SMS that the request
was not approved, **without the reason**. The link name and the phone are free again; the request
is deleted after 90 days.

### 2.3 Grant another trial

One free trial per phone. When there is a reason for a second one (the first was a test, a second
branch...), on a **completed** request, or on the institute's page in its **Sign-up** [সাইন আপ]
card: **Grant another trial** [আরেকটি ট্রায়াল দিন], a reason of 3 to 500 characters. It can be
done once per request, and the card then shows who granted it and why. The phone may then sign up
once more; the first institute stays as it is.

## 3. The institute list

**Institutes** [প্রতিষ্ঠান] → **Self-serve** [নিজে সাইন আপ] adds two choices:

- **Signed up today** [আজ সাইন আপ করেছে]: self-serve institutes made today (Dhaka time).
- **Self-serve, no plan** [নিজে সাইন আপ, প্ল্যান নেই]: made from the website but not yet given
  their trial. The nightly job should finish them; one that stays here is stuck: tell the
  developers.

An admin's **Add institute** [প্রতিষ্ঠান যোগ করুন] refuses a link name a live sign-up request holds; reject that
request first, or pick another name.

## To check

- The SMS texts' contact line ("For help, contact Jantrik"): the owner to give a number or
  address.
- The Bangla labels above against the live platform.
