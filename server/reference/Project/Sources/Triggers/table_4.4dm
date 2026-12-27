#DECLARE() : Integer
Case of 
	: (Trigger event=On Saving New Record Event)
		MobileChange_log("Payslips"; String([Payslips]ID); "create"; "")
	: (Trigger event=On Saving Existing Record Event)
		MobileChange_log("Payslips"; String([Payslips]ID); "update"; "")
	: (Trigger event=On Deleting Record Event)
		MobileChange_log("Payslips"; String([Payslips]ID); "delete"; "")
End case 
return 0
