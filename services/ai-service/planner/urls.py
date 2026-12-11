from django.urls import path

from .views import PlannerAIPlanView, PlannerPlanView

urlpatterns = [
    path('plan/', PlannerPlanView.as_view(), name='planner-plan'),
    path('ai-plan/', PlannerAIPlanView.as_view(), name='planner-ai-plan'),
]
