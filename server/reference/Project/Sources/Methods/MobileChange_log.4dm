//%attributes = {"invisible":true,"preemptive":"capable"}
// Called from table triggers, so the log row shares the write's transaction.
#DECLARE($dataClass : Text; $key : Text; $operation : Text; $scope : Text)

CREATE RECORD([MobileChanges])
[MobileChanges]dataClassName:=$dataClass
[MobileChanges]recordKey:=$key
[MobileChanges]operation:=$operation
[MobileChanges]scopeKey:=$scope
[MobileChanges]loggedAt:=((Current date-!1970-01-01!)*86400)+(Current time+0)
SAVE RECORD([MobileChanges])
UNLOAD RECORD([MobileChanges])
