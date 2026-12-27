#DECLARE() : Integer
Case of 
	: (Trigger event=On Saving New Record Event)
		MobileChange_log("Companies"; String([Companies]ID); "create"; "")
	: (Trigger event=On Saving Existing Record Event)
		MobileChange_log("Companies"; String([Companies]ID); "update"; "")
	: (Trigger event=On Deleting Record Event)
		MobileChange_log("Companies"; String([Companies]ID); "delete"; "")
End case 
return 0
