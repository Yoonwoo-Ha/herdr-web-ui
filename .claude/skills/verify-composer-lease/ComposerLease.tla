---------------------------- MODULE ComposerLease ----------------------------
EXTENDS Naturals, Sequences
CONSTANTS LockModes, Cases, AllowExpiry, Interleavings, Mutation
VARIABLES locked, scenario, history, seen, fence, notified, tab, moved, edit,
          lostEdit, unrestricted
vars == <<locked, scenario, history, seen, fence, notified, tab, moved, edit,
          lostEdit, unrestricted>>
Tabs == {1, 2}
Keys == {"old", "new"}
Other(t) == 3-t
Original == <<1>>
\* Token 2 is a new occurrence of the SAME character as 1 (only the oracle distinguishes them).
Prefix(v) == v # <<>> /\ Head(v) \in {1, 2}
Chars(v) == {v[i] : i \in 1..Len(v)}
Quoted == scenario = "quote"
Movable == scenario \in {"move", "quote"}
Fixed == UNCHANGED <<locked, scenario>>

\* Each whole task chooses ONE view. history records storage writes in commit order,
\* including intermediate prefixes; a prefix is data for future reads, NOT a Next step.
Row(t,k,d) == [by |-> t, event |-> k, db |-> d]
Top == Len(history)
Latest == history[Top].db
View(i) == history[i].db
Views(t) == seen[t]..Top
LockViews(t,k) == {i \in Views(t) : ~locked \/ i >= fence[k]}
Publish(t,rows) ==
  /\ history' = history \o rows
  /\ seen' = [seen EXCEPT ![t] = Top + Len(rows)]
Release(k) == fence' = IF locked THEN [fence EXCEPT ![k] = Len(history')] ELSE fence
Busy(d,k) == IF d.lease[k] = 0 THEN FALSE ELSE tab[d.lease[k]].pc # "gone"
Adopt(t,d,k) == IF d.text[k] = <<>> THEN tab[t].local \ {k}
                ELSE tab[t].local \cup (d.mark \cap {k})
Handed == {t \in Tabs : tab[t].pc # "idle"}

\* A persisted draft (ComposerDraftStore.set/restorePending) already read in each tab.
Init ==
  /\ locked \in LockModes /\ scenario \in Cases
  /\ \E dest \in {<<>>, <<4>>} :
       history = <<Row(0,"",[text |-> [k \in Keys |-> IF k = "old" THEN Original ELSE dest],
                             lease |-> [k \in Keys |-> 0], mark |-> IF Quoted THEN {"old"} ELSE {}])>>
  /\ seen = [t \in Tabs |-> 1] /\ notified = seen /\ fence = [k \in Keys |-> 1]
  /\ tab = [t \in Tabs |-> [pc |-> "idle", k |-> "", edited |-> FALSE, local |-> Latest.mark]]
  /\ moved = FALSE /\ edit = 0 /\ lostEdit = FALSE /\ unrestricted = FALSE

\* Composer.send -> underSendLock -> claim/refresh/begin -> isAgentOnly/onSend.
\* Both lease checks, text/mark reads, lease publication and handoff are one callback.
Handoff(t,k) == \E i \in LockViews(t,k) :
  LET d == View(i)
      agentOnly == k \in Adopt(t,d,k) /\ Mutation # "omitRestriction"
  IN
  /\ Fixed /\ tab[t].pc = "idle" /\ (k = "old" \/ Movable)
  /\ d.text[k] = Original /\ (~Busy(d,k) \/ Mutation = "ignoreLease")
  /\ Publish(t, <<Row(t,k,[Latest EXCEPT !.lease[k] = t])>>) /\ Release(k)
  /\ tab' = [tab EXCEPT ![t].pc = "wait", ![t].k = k, ![t].local = Adopt(t,d,k)]
  /\ unrestricted' = (unrestricted \/ (Quoted /\ ~agentOnly))
  /\ UNCHANGED <<notified, moved, edit, lostEdit>>

\* carryPaneState -> underSendLock(old) -> drafts.move. Source text, source lease,
\* destination and restriction come from d; every write below belongs to THAT SAME task.
Move(t) == \E i \in LockViews(t,"old") :
  LET d == View(i)
      marked == "old" \in (Adopt(t,d,"old") \cup d.mark)
      m == IF marked THEN [Latest EXCEPT !.mark = @ \cup {"new"}] ELSE Latest
      copy == [m EXCEPT !.text["new"] = d.text["old"]]
      clear == [copy EXCEPT !.text["old"] = <<>>]
      finish == [clear EXCEPT !.mark = @ \ {"old"}]
      rows == (IF marked THEN <<Row(t,"",m)>> ELSE <<>>) \o <<Row(t,"new",copy)>>
              \o (IF Mutation = "keepSource" THEN <<>> ELSE <<Row(t,"old",clear), Row(t,"",finish)>>)
  IN
  /\ Fixed /\ Movable /\ ~moved /\ tab[t].pc = "idle"
  /\ d.text["old"] = Original /\ ~Busy(d,"old") /\ d.text["new"] = <<>>
  /\ Publish(t,rows) /\ Release("old") /\ moved' = TRUE
  /\ tab' = [tab EXCEPT ![t].local = IF marked THEN (@ \ {"old"}) \cup {"new"} ELSE @ \ {"old","new"}]
  /\ UNCHANGED <<notified, edit, lostEdit, unrestricted>>

\* ComposerDraftStore.set(...,"box"): a later input task appends or empties the box.
EditBox(t) == \E i \in Views(t) :
  /\ Fixed /\ scenario \in {"edit","append","retype"} /\ edit = 0 /\ Handed # {}
  /\ tab[t].pc # "gone" /\ View(i).text["old"] = Original
  /\ \E op \in {"append","clear"} :
       /\ (scenario = "edit" \/ (op = "append") = (scenario = "append"))
       /\ LET v == IF op = "append" THEN Append(Original,3) ELSE <<>> IN
          Publish(t, <<Row(t,"old",[Latest EXCEPT !.text["old"] = v])>>)
       /\ edit' = IF op = "append" THEN 3 ELSE t
       /\ tab' = [tab EXCEPT ![t].edited = @ \/ (op = "clear" /\ tab[t].pc = "wait")]
  /\ UNCHANGED <<fence, notified, moved, lostEdit, unrestricted>>

\* ComposerDraftStore.set(...,"box"): the editor retypes the same bytes on a later turn.
Retype(t) == \E i \in Views(t) :
  /\ Fixed /\ edit = t /\ tab[t].pc # "gone" /\ View(i).text["old"] = <<>>
  /\ "retypeBeforeRefresh" \in Interleavings \/ tab[Other(t)].pc # "wait" \/ tab[Other(t)].edited
  /\ Publish(t, <<Row(t,"old",[Latest EXCEPT !.text["old"] = <<2>>])>>) /\ edit' = 3
  /\ UNCHANGED <<tab, fence, notified, moved, lostEdit, unrestricted>>

\* onDraftStorage -> refresh(key): the oldest outstanding remote text/lease event.
\* Its handler reads storage as visible NOW, not the event's historical newValue.
Deliver(t) == \E i \in Views(t) :
  LET pending == {j \in (notified[t]+1)..Top : history[j].by = Other(t) /\ history[j].event # ""}
      j == CHOOSE n \in pending : \A p \in pending : n <= p
      k == history[j].event
  IN
  /\ Fixed /\ tab[t].pc # "gone" /\ pending # {} /\ i >= j
  /\ seen' = [seen EXCEPT ![t] = i] /\ notified' = [notified EXCEPT ![t] = j]
  /\ tab' = [tab EXCEPT ![t].local = Adopt(t,View(i),k),
                        ![t].edited = @ \/ (tab[t].pc = "wait" /\ tab[t].k = k /\ ~Prefix(View(i).text[k]))]
  /\ UNCHANGED <<history, fence, moved, edit, lostEdit, unrestricted>>

\* Composer.send's result.then(settle)...finally(ended): refresh, trim, store, end.
\* The promise reaction chain is outside the claim lock. The text write precedes the
\* lease removal; both use the single view chosen for this checkpoint.
Ack(t) == \E i \in Views(t) :
  LET k == tab[t].k
      v == View(i).text[k]
      keep == IF Mutation = "clearAll" THEN <<>>
              ELSE IF tab[t].edited \/ ~Prefix(v) THEN v ELSE Tail(v)
      write == [Latest EXCEPT !.text[k] = keep]
  IN
  /\ Fixed /\ tab[t].pc = "wait" /\ ~Quoted
  /\ "staleAck" \in Interleavings \/ v = Latest.text[k]
  /\ scenario # "retype" \/ edit = 3
  /\ Publish(t, <<Row(t,k,write), Row(t,k,[write EXCEPT !.lease[k] = 0])>>)
  /\ tab' = [tab EXCEPT ![t].pc = "done"]
  /\ lostEdit' = (lostEdit \/ ~((Chars(Latest.text[k]) \cap {2,3}) \subseteq Chars(keep)))
  /\ UNCHANGED <<fence, notified, moved, edit, unrestricted>>

\* sendLease's TTL check: advance past the abandoned sender's deadline, no storage write.
Expire(t) ==
  /\ Fixed /\ AllowExpiry /\ tab[t].pc = "wait" /\ tab' = [tab EXCEPT ![t].pc = "gone"]
  /\ UNCHANGED <<history, seen, fence, notified, moved, edit, lostEdit, unrestricted>>

Next ==
  \/ \E t \in Tabs, k \in Keys : Handoff(t,k)
  \/ \E t \in Tabs : Move(t) \/ EditBox(t) \/ Retype(t) \/ Deliver(t) \/ Ack(t) \/ Expire(t)
Spec == Init /\ [][Next]_vars

SentAtMostOnce == Handed # Tabs
AckRemovesOnlySent == ~lostEdit
AgentOnlyNeverToShell == ~unrestricted
\* Check committed task boundaries and accepted handoffs through stale views,
\* not a transient copy prefix inside the move's write batch.
MoveNeverDuplicates ==
  /\ ~(\A k \in Keys : Latest.text[k] = Original /\ ~Busy(Latest,k))
  /\ {tab[t].k : t \in Handed} # Keys
=============================================================================
