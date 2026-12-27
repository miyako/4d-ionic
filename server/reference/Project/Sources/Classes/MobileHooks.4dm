// Application side of the companion: policy, actions and message delivery.
shared singleton Class constructor()
	
Function allowsGuest() : Boolean
	return True
	
Function appConfig() : Object
	return {appId: "field"; name: "Field reference"; minimumClient: "0.1.0"}
	
	// Privilege needed to see changes of a dataclass. Null = never reported.
Function policy($dataClass : Text) : Object
	Case of 
		: ($dataClass="Companies") | ($dataClass="Employees") | ($dataClass="商品")
			return {privilege: "read"}
		: ($dataClass="Payslips")
			return {privilege: "payroll"}
	End case 
	return Null
	
	// "*" = unrestricted; otherwise the scope recorded by the triggers.
Function scopeKey($dataClass : Text) : Text
	If (Session.hasPrivilege("refAdmin"))
		return "*"
	End if 
	return (Session.storage.mobile=Null) ? "-" : String(Session.storage.mobile.companyID)
	
	// The reference server has no mail gateway: codes land in a local mailbox folder.
Function deliverCode($email : Text; $code : Text)
	var $folder : 4D.Folder
	var $ok : Boolean
	$folder:=Folder(fk data folder).folder("mailbox")
	$ok:=$folder.create()
	$folder.file(Generate digest(Lowercase($email); SHA256 digest)+".txt").setText($code)
	
Function actionDefinitions() : Collection
	return [\
		{name: "giveRaise"; label: "Give raise"; dataClass: "Employees"; queueable: True; idempotent: True; parameters: [{name: "clientRef"; type: "string"}; {name: "amount"; type: "number"}]}; \
		{name: "payNow"; label: "Pay now"; queueable: False; idempotent: False; parameters: [{name: "amount"; type: "number"}]}]
	
Function runAction($name : Text; $params : Object) : Object
	var $employee : cs.EmployeesEntity
	var $status : Object
	Case of 
		: ($name="giveRaise")
			$employee:=ds.Employees.query("clientRef === :1"; $params.clientRef).first()
			If ($employee=Null)
				return {success: False; statusText: "Employee not found"}
			End if 
			$employee.salary:=$employee.salary+Num($params.amount)
			$status:=$employee.save()
			return {success: $status.success; statusText: ""; result: {salary: $employee.salary}}
	End case 
	return {success: False; statusText: "Not available offline"}
