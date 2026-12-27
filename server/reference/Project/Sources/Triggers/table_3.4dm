#DECLARE() : Integer
Case of 
	: (Trigger event=On Saving New Record Event)
		MobileChange_log("商品"; String([商品]コード); "create"; "")
	: (Trigger event=On Saving Existing Record Event)
		MobileChange_log("商品"; String([商品]コード); "update"; "")
	: (Trigger event=On Deleting Record Event)
		MobileChange_log("商品"; String([商品]コード); "delete"; "")
End case 
return 0
