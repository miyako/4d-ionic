#DECLARE() : Integer
var $key; $scope; $oldScope : Text
$key:=String([Employees]ID)
$scope:=String([Employees]companyID)
Case of 
	: (Trigger event=On Saving New Record Event)
		MobileChange_log("Employees"; $key; "create"; $scope)
	: (Trigger event=On Saving Existing Record Event)
		$oldScope:=String(Old([Employees]companyID))
		If ($oldScope#$scope)  // leaving a scope is a deletion for those who lose access
			MobileChange_log("Employees"; $key; "delete"; $oldScope)
			MobileChange_log("Employees"; $key; "create"; $scope)
		Else 
			MobileChange_log("Employees"; $key; "update"; $scope)
		End if 
	: (Trigger event=On Deleting Record Event)
		MobileChange_log("Employees"; $key; "delete"; $scope)
End case 
return 0
